import { randomUUID } from 'node:crypto';

import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';

import { formatDateAsAccessDay, getUruguayTime } from '@/src/context/shared/utils/date.utils';
import { validateMongoId } from '@/src/context/shared/utils/validateMongoId.validator';

import {
  ACTION_TTL_MS,
  CHAT_BUDGET_MS,
  CONTEXT_MESSAGES,
  DEFAULT_ASSISTANT_NAME,
  DEFAULT_DAILY_MESSAGE_LIMIT,
  HISTORY_MESSAGES,
  MAX_TOOL_CALLS_PER_ITERATION,
  MAX_TOOL_ITERATIONS,
  RETRY_FAST_FAILURE_MS,
  RETRY_MAX_WAIT_MS,
  RETRY_MIN_BUDGET_MS,
  RETRY_MIN_WAIT_MS,
  STALE_PROCESSING_MS,
  UNVERIFIED_RESULT_SUMMARY,
} from './ai.constants';
import type {
  AiActionRecord,
  AiFeedback,
  AiMessageRecord,
  AiMessageView,
  AiOperation,
  AiPendingActionView,
  AiTurnMetrics,
  AiUsageView,
} from './entities/ai.entity';
import {
  AiCompletion,
  AiCompletionRequest,
  AiProvider,
  AiProviderError,
  AiProviderMessage,
} from './providers/ai-provider';
import { AiRepository } from './repositories/ai.repository';
import { buildSystemPrompt } from './services/ai-prompt';
import { AI_TOOLS, AiToolsService, PROPOSAL_TOOL, ProposalDraft } from './services/ai-tools.service';
import { ScheduleChangeResult, ScheduleChangesService } from './services/schedule-changes.service';

const UNAVAILABLE_MESSAGE = 'El asistente no está disponible en este momento. Probá de nuevo en un rato.';
const EMPTY_ANSWER = 'No pude armar una respuesta. ¿Me lo preguntás de otra forma?';
/** Fixed text: the model must not word a proposal as if it were already done. */
const PROPOSAL_ANSWER =
  'Te preparé esta propuesta 💪 Todavía no hice ningún cambio: revisala y confirmala desde la tarjeta.';

const INCOMPLETE_PROPOSAL_ANSWER =
  'No pude armar la propuesta completa. ¿Me decís de nuevo todos los cambios juntos?';
const RESET_ANSWER = 'Empezaste una nueva charla, así que descarté esta propuesta. No hice ningún cambio.';

interface TurnResult {
  content: string;
  proposal?: AiOperation[];
}

@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);

  constructor(
    private readonly aiRepository: AiRepository,
    private readonly aiProvider: AiProvider,
    private readonly aiToolsService: AiToolsService,
    private readonly scheduleChangesService: ScheduleChangesService,
    private readonly configService: ConfigService,
  ) {}

  async getHistory(clientId: string) {
    const epoch = await this.aiRepository.getEpoch(clientId);
    const [records, used] = await Promise.all([
      this.aiRepository.listMessages(clientId, epoch, HISTORY_MESSAGES),
      this.aiRepository.getDailyCount(clientId, this.today()),
    ]);
    return {
      assistantName: this.assistantName,
      messages: await this.toViews(clientId, records),
      usage: this.toUsage(used),
    };
  }

  async chat(clientId: string, content: string) {
    if (!this.aiProvider.isConfigured()) {
      throw new ServiceUnavailableException(UNAVAILABLE_MESSAGE);
    }

    const startedAt = new Date();
    const day = this.today();
    const used = await this.aiRepository.reserveDailyMessage(clientId, day, this.dailyLimit);
    if (used === null) {
      throw new HttpException(
        `Llegaste al límite de ${this.dailyLimit} mensajes por día. Podés seguir mañana.`,
        HttpStatus.TOO_MANY_REQUESTS,
      );
    }

    const metrics: AiTurnMetrics = {
      provider: this.aiProvider.name,
      model: this.aiProvider.model,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      latencyMs: 0,
      toolsCalled: [],
    };
    let epoch: number | undefined;
    try {
      epoch = await this.aiRepository.getEpoch(clientId);
      const turn = await this.runTurn(clientId, epoch, content, startedAt.getTime() + CHAT_BUDGET_MS, metrics);
      metrics.latencyMs = Date.now() - startedAt.getTime();

      const action = turn.proposal && (await this.createAction(clientId, epoch, turn.proposal));
      const [, answer] = await this.aiRepository.saveMessages([
        { clientId, role: 'user', content, conversationEpoch: epoch, createdAt: startedAt },
        {
          clientId,
          role: 'assistant',
          content: turn.proposal && !action ? RESET_ANSWER : turn.content,
          conversationEpoch: epoch,
          createdAt: new Date(),
          pendingActionId: action?.id,
          proposal: action && { operations: action.operations, expiresAt: action.expiresAt },
          metrics,
        },
      ]);
      return { message: this.toView(answer, action), usage: this.toUsage(used) };
    } catch (error) {
      metrics.latencyMs = Date.now() - startedAt.getTime();
      metrics.error = this.errorCode(error);
      this.logger.error(`Chat turn failed (${metrics.provider}): ${metrics.error}`);
      await this.recordFailedTurn(clientId, day, epoch, content, startedAt, metrics);
      throw new ServiceUnavailableException(UNAVAILABLE_MESSAGE);
    }
  }

  async reset(clientId: string) {
    await this.aiRepository.startNewEpoch(clientId);
    // Their cards are gone from the app, so they must not stay confirmable.
    await this.aiRepository.cancelPendingActions(clientId);
    const used = await this.aiRepository.getDailyCount(clientId, this.today());
    return { messages: [] as AiMessageView[], usage: this.toUsage(used) };
  }

  async confirmAction(clientId: string, actionId: string) {
    this.assertActionId(actionId);
    const now = new Date();
    await this.aiRepository.failStaleActions(
      clientId,
      new Date(now.getTime() - STALE_PROCESSING_MS),
      UNVERIFIED_RESULT_SUMMARY,
    );

    const claimed = await this.aiRepository.claimAction(clientId, actionId, now);
    if (claimed === 'busy') {
      throw new ConflictException('Ya estamos procesando otro cambio tuyo. Esperá unos segundos.');
    }
    if (!claimed) {
      return this.rejectUnavailableAction(clientId, actionId, now);
    }

    const result = await this.executeAction(clientId, claimed);
    // The schedules already changed: from here on, failures are logged and never hide the result.
    const finished = await this.finishAction(clientId, actionId, result);
    const message = await this.saveResultMessage(clientId, result);
    return {
      action: this.toActionView(finished ?? { ...claimed, ...result }),
      message: this.toView(message),
    };
  }

  async cancelAction(clientId: string, actionId: string) {
    this.assertActionId(actionId);
    const now = new Date();
    const cancelled = await this.aiRepository.cancelAction(clientId, actionId, now);
    if (!cancelled) {
      return this.rejectUnavailableAction(clientId, actionId, now);
    }
    return { action: this.toActionView(cancelled) };
  }

  async setFeedback(clientId: string, messageId: string, feedback: AiFeedback | null) {
    const record = validateMongoId(messageId)
      ? await this.aiRepository.setFeedback(clientId, messageId, feedback)
      : null;
    if (!record) {
      throw new NotFoundException('Mensaje no encontrado');
    }
    const [message] = await this.toViews(clientId, [record]);
    return { message };
  }

  // ---------- Chat turn ----------

  private async runTurn(
    clientId: string,
    epoch: number,
    content: string,
    deadline: number,
    metrics: AiTurnMetrics,
  ): Promise<TurnResult> {
    const history = await this.aiRepository.listMessages(clientId, epoch, CONTEXT_MESSAGES);
    const views = await this.toViews(clientId, history);
    const lastAction = [...views].reverse().find(({ pendingAction }) => pendingAction)?.pendingAction;

    const messages: AiProviderMessage[] = [
      { role: 'system', content: buildSystemPrompt(this.assistantName, lastAction) },
      ...history.map(({ role, content: text }) => ({ role, content: text })),
      { role: 'user', content },
    ];

    const draft = new ProposalDraft();
    for (let iteration = 1; iteration <= MAX_TOOL_ITERATIONS; iteration++) {
      const isLast = iteration === MAX_TOOL_ITERATIONS;
      // The last call must answer with text, unless a proposal is waiting: then a tool
      // call means that it was not complete yet.
      const allowTools = !isLast || draft.operations.length > 0;
      const completion = await this.complete({ messages, tools: AI_TOOLS, allowTools }, deadline, metrics);
      metrics.promptTokens += completion.promptTokens;
      metrics.completionTokens += completion.completionTokens;
      metrics.totalTokens += completion.totalTokens;

      if (completion.toolCalls.length === 0 && draft.operations.length > 0) {
        return { content: PROPOSAL_ANSWER, proposal: draft.operations };
      }
      if (completion.toolCalls.length === 0 || !allowTools) {
        return { content: completion.content || EMPTY_ANSWER };
      }
      if (isLast) {
        return { content: INCOMPLETE_PROPOSAL_ANSWER };
      }

      const toolCalls = completion.toolCalls.slice(0, MAX_TOOL_CALLS_PER_ITERATION);
      messages.push({ role: 'assistant', content: completion.content, toolCalls });
      // Taken from the whole response: a proposal cut by the limit above would be partial.
      const proposals = completion.toolCalls.filter(({ name }) => name === PROPOSAL_TOOL);
      const proposalOutput =
        proposals.length > 0 ? this.aiToolsService.propose(clientId, proposals, draft) : undefined;
      const outputs = await Promise.all(
        toolCalls.map(call =>
          call.name === PROPOSAL_TOOL && proposalOutput
            ? proposalOutput
            : this.aiToolsService.run(clientId, call),
        ),
      );
      await proposalOutput;
      for (const [index, output] of outputs.entries()) {
        const { id, name } = toolCalls[index];
        // The name comes from the model: only known ones are stored.
        metrics.toolsCalled.push(AI_TOOLS.some(tool => tool.name === name) ? name : 'unknown');
        messages.push({ role: 'tool', toolCallId: id, content: output });
      }
    }
    return { content: EMPTY_ANSWER };
  }

  /** Repeats only the model call, so a retry cannot run a tool or store anything twice. */
  private async complete(
    request: Omit<AiCompletionRequest, 'timeoutMs'>,
    deadline: number,
    metrics: AiTurnMetrics,
  ): Promise<AiCompletion> {
    const startedAt = Date.now();
    const timeoutMs = deadline - startedAt;
    if (timeoutMs <= 0) {
      throw new AiProviderError('BudgetExceeded');
    }
    try {
      return await this.aiProvider.complete({ ...request, timeoutMs });
    } catch (error) {
      const failedAt = Date.now();
      const waitMs = Math.round(
        RETRY_MIN_WAIT_MS + Math.random() * (RETRY_MAX_WAIT_MS - RETRY_MIN_WAIT_MS),
      );
      const canRetry =
        error instanceof AiProviderError &&
        error.transient &&
        metrics.retriedError === undefined &&
        failedAt - startedAt <= RETRY_FAST_FAILURE_MS &&
        deadline - failedAt - waitMs >= RETRY_MIN_BUDGET_MS;
      if (!canRetry) {
        throw error;
      }
      metrics.retriedError = error.code;
      this.logger.warn(`Retrying provider call (${metrics.provider}): ${error.code}`);
      await new Promise(resolve => {
        setTimeout(resolve, waitMs);
      });
      return this.complete(request, deadline, metrics);
    }
  }

  /** Gives the message back and keeps the metrics. Must not hide the original failure. */
  private async recordFailedTurn(
    clientId: string,
    day: string,
    epoch: number | undefined,
    content: string,
    createdAt: Date,
    metrics: AiTurnMetrics,
  ): Promise<void> {
    const results = await Promise.allSettled([
      this.aiRepository.releaseDailyMessage(clientId, day),
      epoch === undefined
        ? undefined
        : this.aiRepository.saveMessages([
            { clientId, role: 'user', content, conversationEpoch: epoch, createdAt, metrics },
          ]),
    ]);
    if (results.some(({ status }) => status === 'rejected')) {
      this.logger.error('Failed turn could not be fully recorded');
    }
  }

  // ---------- Actions ----------

  /**
   * Returns undefined when the conversation was reset meanwhile. Checking after the
   * creation leaves no gap: a later reset cancels the action by itself.
   */
  private async createAction(
    clientId: string,
    epoch: number,
    operations: AiOperation[],
  ): Promise<AiActionRecord | undefined> {
    const action = await this.aiRepository.createAction(
      clientId,
      operations,
      new Date(Date.now() + ACTION_TTL_MS),
    );
    if ((await this.aiRepository.getEpoch(clientId)) === epoch) {
      return action;
    }
    await this.aiRepository.cancelAction(clientId, action.id, new Date());
    return undefined;
  }

  private async executeAction(clientId: string, action: AiActionRecord): Promise<ScheduleChangeResult> {
    try {
      return await this.scheduleChangesService.execute(clientId, action.operations);
    } catch (error) {
      this.logger.error(`Action execution failed: ${this.errorCode(error)}`);
      return { status: 'failed', resultSummary: UNVERIFIED_RESULT_SUMMARY };
    }
  }

  private async finishAction(
    clientId: string,
    actionId: string,
    { status, resultSummary }: ScheduleChangeResult,
  ): Promise<AiActionRecord | null> {
    try {
      return await this.aiRepository.finishAction(clientId, actionId, status, resultSummary);
    } catch (error) {
      this.logger.error(`Action result could not be stored: ${this.errorCode(error)}`);
      return null;
    }
  }

  private async saveResultMessage(
    clientId: string,
    { status, resultSummary }: ScheduleChangeResult,
  ): Promise<AiMessageRecord> {
    const message = {
      clientId,
      role: 'assistant' as const,
      content: `${status === 'confirmed' ? '✅' : '⚠️'} ${resultSummary}`,
      conversationEpoch: 0,
      createdAt: new Date(),
    };
    try {
      message.conversationEpoch = await this.aiRepository.getEpoch(clientId);
      const [saved] = await this.aiRepository.saveMessages([message]);
      return saved;
    } catch (error) {
      this.logger.error(`Action message could not be stored: ${this.errorCode(error)}`);
      return { ...message, id: randomUUID() };
    }
  }

  private assertActionId(actionId: string): void {
    if (!validateMongoId(actionId)) {
      throw new NotFoundException('Acción no encontrada');
    }
  }

  private async rejectUnavailableAction(clientId: string, actionId: string, now: Date): Promise<never> {
    const action = await this.aiRepository.findAction(clientId, actionId);
    if (!action) {
      // TTL may have removed the action while its message is still in the history.
      if (await this.aiRepository.hasMessageForAction(clientId, actionId)) {
        throw new ConflictException('La propuesta venció. Pedísela de nuevo al asistente.');
      }
      throw new NotFoundException('Acción no encontrada');
    }

    switch (this.toActionView(action, now).status) {
      case 'expired':
        await this.aiRepository.markExpired(clientId, actionId, now);
        throw new ConflictException('La propuesta venció. Pedísela de nuevo al asistente.');
      case 'pending':
        throw new ConflictException('El cambio ya se está procesando.');
      case 'cancelled':
        throw new ConflictException('La propuesta ya fue cancelada.');
      default:
        throw new ConflictException('La propuesta ya fue procesada.');
    }
  }

  // ---------- Views ----------

  private async toViews(clientId: string, records: AiMessageRecord[]): Promise<AiMessageView[]> {
    const actionIds = records.flatMap(({ pendingActionId }) => (pendingActionId ? [pendingActionId] : []));
    const actions = await this.aiRepository.findActions(clientId, actionIds);
    const actionsById = new Map(actions.map(action => [action.id, action]));
    return records.map(record =>
      this.toView(record, record.pendingActionId ? actionsById.get(record.pendingActionId) : undefined),
    );
  }

  private toView(record: AiMessageRecord, action?: AiActionRecord): AiMessageView {
    return {
      id: record.id,
      role: record.role,
      content: record.content,
      createdAt: record.createdAt.toISOString(),
      feedback: record.feedback,
      pendingAction: action ? this.toActionView(action) : this.expiredActionView(record),
    };
  }

  private expiredActionView({ pendingActionId, proposal }: AiMessageRecord): AiPendingActionView | undefined {
    return pendingActionId && proposal
      ? {
          id: pendingActionId,
          status: 'expired',
          operations: proposal.operations,
          expiresAt: proposal.expiresAt.toISOString(),
        }
      : undefined;
  }

  /** Maps the stored action, including internal states, to the API contract. */
  private toActionView(action: AiActionRecord, now = new Date()): AiPendingActionView {
    const view = {
      id: action.id,
      operations: action.operations,
      expiresAt: action.expiresAt.toISOString(),
      resultSummary: action.resultSummary,
    };
    if (action.status === 'processing') {
      const claimedAt = action.processingAt?.getTime() ?? 0;
      return now.getTime() - claimedAt >= STALE_PROCESSING_MS
        ? { ...view, status: 'failed', resultSummary: UNVERIFIED_RESULT_SUMMARY }
        : { ...view, status: 'pending' };
    }
    if (action.status === 'pending' && action.expiresAt <= now) {
      return { ...view, status: 'expired' };
    }
    return { ...view, status: action.status };
  }

  private toUsage(used: number): AiUsageView {
    const limit = this.dailyLimit;
    return { used, limit, remaining: Math.max(limit - used, 0) };
  }

  // ---------- Configuration ----------

  private get assistantName(): string {
    return this.configService.get<string>('AI_ASSISTANT_NAME')?.trim() || DEFAULT_ASSISTANT_NAME;
  }

  private get dailyLimit(): number {
    const limit = Number(this.configService.get<string>('AI_DAILY_MESSAGE_LIMIT'));
    return Number.isInteger(limit) && limit > 0 ? limit : DEFAULT_DAILY_MESSAGE_LIMIT;
  }

  /** Calendar day in America/Montevideo. */
  private today(): string {
    return formatDateAsAccessDay(getUruguayTime());
  }

  private errorCode(error: unknown): string {
    if (error instanceof AiProviderError) {
      return error.code;
    }
    return error instanceof Error ? error.name : 'Unknown';
  }
}
