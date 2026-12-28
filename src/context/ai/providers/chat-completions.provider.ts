import { randomUUID } from 'node:crypto';

import type { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';

import {
  AiCompletion,
  AiCompletionRequest,
  AiProvider,
  AiProviderError,
  AiProviderMessage,
  AiToolCall,
} from './ai-provider';
import { describeProviderError, isTransientProviderError } from './provider-error';

type ChatParams = OpenAI.Chat.ChatCompletionCreateParamsNonStreaming;
type FunctionToolCall = OpenAI.Chat.ChatCompletionMessageFunctionToolCall;

export interface ChatCompletionsSettings {
  name: string;
  apiKeyVariable: string;
  modelVariable: string;
  defaultModel: string;
}

/**
 * Shared code for APIs that speak OpenAI's Chat Completions format. Subclasses
 * own the client (URL and key) and the parameters their API documents.
 */
export abstract class ChatCompletionsProvider extends AiProvider {
  readonly name: string;
  private client?: OpenAI;

  constructor(
    private readonly configService: ConfigService,
    private readonly settings: ChatCompletionsSettings,
  ) {
    super();
    this.name = settings.name;
  }

  get model(): string {
    return this.read(this.settings.modelVariable) || this.settings.defaultModel;
  }

  isConfigured(): boolean {
    return Boolean(this.read(this.settings.apiKeyVariable));
  }

  async complete(request: AiCompletionRequest): Promise<AiCompletion> {
    const { messages, allowTools, timeoutMs } = request;
    try {
      const completion = await this.getClient().chat.completions.create(
        {
          model: this.model,
          messages: messages.map(message => this.toApiMessage(message)),
          tool_choice: allowTools ? 'auto' : 'none',
          ...this.buildParams(request),
        },
        // `timeout` only covers the wait for headers; the signal also bounds the body.
        { timeout: timeoutMs, signal: AbortSignal.timeout(timeoutMs) },
      );

      const message = completion.choices?.[0]?.message;
      return {
        content: message?.content?.trim() ?? '',
        toolCalls: (message?.tool_calls ?? []).flatMap(call =>
          'function' in call ? [this.toToolCall(call)] : [],
        ),
        promptTokens: completion.usage?.prompt_tokens ?? 0,
        completionTokens: completion.usage?.completion_tokens ?? 0,
        totalTokens: completion.usage?.total_tokens ?? 0,
      };
    } catch (error) {
      throw new AiProviderError(describeProviderError(error), isTransientProviderError(error));
    }
  }

  /** The URL must be explicit: the SDK would otherwise read OPENAI_BASE_URL. */
  protected abstract createClient(apiKey: string | undefined): OpenAI;

  /** Tools and any parameter that is not common to every provider. */
  protected abstract buildParams(request: AiCompletionRequest): Partial<ChatParams>;

  /** Data the API needs back with the tool call, if any. */
  protected readMetadata(_call: FunctionToolCall): unknown {
    return undefined;
  }

  protected writeMetadata(_metadata: unknown): Partial<FunctionToolCall> {
    return {};
  }

  private read(variable: string): string | undefined {
    return this.configService.get<string>(variable)?.trim();
  }

  /** Created on first use: the SDK throws without a key and the app must still boot. */
  private getClient(): OpenAI {
    this.client ??= this.createClient(this.read(this.settings.apiKeyVariable));
    return this.client;
  }

  private toToolCall(call: FunctionToolCall): AiToolCall {
    const providerMetadata = this.readMetadata(call);
    return {
      // Results are matched by id, so a call without one gets a local id.
      id: call.id || `call_${randomUUID()}`,
      name: call.function.name,
      arguments: call.function.arguments || '{}',
      ...(providerMetadata !== undefined && { providerMetadata }),
    };
  }

  private toApiMessage(message: AiProviderMessage): OpenAI.Chat.ChatCompletionMessageParam {
    if (message.role === 'tool') {
      return { role: 'tool', content: message.content, tool_call_id: message.toolCallId };
    }
    if (message.role === 'assistant' && message.toolCalls?.length) {
      return {
        role: 'assistant',
        content: message.content || null,
        tool_calls: message.toolCalls.map(call => ({
          id: call.id,
          type: 'function' as const,
          function: { name: call.name, arguments: call.arguments },
          ...this.writeMetadata(call.providerMetadata),
        })),
      };
    }
    return { role: message.role, content: message.content };
  }
}
