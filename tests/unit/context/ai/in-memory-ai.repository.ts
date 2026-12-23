import {
  AiActionRecord,
  AiFeedback,
  AiMessageRecord,
  AiOperation,
} from "../../../../src/context/ai/entities/ai.entity";
import { AiRepository } from "../../../../src/context/ai/repositories/ai.repository";

/** Same observable semantics as MongoAiRepository; each method body is atomic. */
export class InMemoryAiRepository extends AiRepository {
  epochs = new Map<string, number>();
  messages: AiMessageRecord[] = [];
  actions: AiActionRecord[] = [];
  usage = new Map<string, number>();
  private sequence = 0;

  async getEpoch(clientId: string) {
    return this.epochs.get(clientId) ?? 0;
  }

  async startNewEpoch(clientId: string) {
    this.epochs.set(clientId, (this.epochs.get(clientId) ?? 0) + 1);
    return this.epochs.get(clientId)!;
  }

  async saveMessages(messages: Omit<AiMessageRecord, "id">[]) {
    const saved = messages.map(message => ({ ...message, id: this.nextId() }));
    this.messages.push(...saved);
    return saved;
  }

  async listMessages(clientId: string, epoch: number, limit: number) {
    return this.messages
      .filter(m => m.clientId === clientId && m.conversationEpoch === epoch && !m.metrics?.error)
      .slice(-limit);
  }

  async setFeedback(clientId: string, messageId: string, feedback: AiFeedback | null) {
    const message = this.messages.find(
      m => m.id === messageId && m.clientId === clientId && m.role === "assistant",
    );
    if (!message) return null;
    message.feedback = feedback ?? undefined;
    return message;
  }

  async hasMessageForAction(clientId: string, actionId: string) {
    return this.messages.some(m => m.clientId === clientId && m.pendingActionId === actionId);
  }

  async createAction(clientId: string, operations: AiOperation[], expiresAt: Date) {
    const action: AiActionRecord = { id: this.nextId(), clientId, status: "pending", operations, expiresAt };
    this.actions.push(action);
    return { ...action };
  }

  async findAction(clientId: string, actionId: string) {
    return this.find(clientId, actionId) ?? null;
  }

  async findActions(clientId: string, actionIds: string[]) {
    return this.actions.filter(a => a.clientId === clientId && actionIds.includes(a.id));
  }

  async claimAction(clientId: string, actionId: string, now: Date) {
    const action = this.findLive(clientId, actionId, now);
    if (!action) return null;
    if (this.actions.some(a => a.clientId === clientId && a.status === "processing")) return "busy";
    Object.assign(action, { status: "processing", processingAt: now });
    return { ...action };
  }

  async finishAction(
    clientId: string,
    actionId: string,
    status: "confirmed" | "failed",
    resultSummary: string,
  ) {
    const action = this.find(clientId, actionId);
    if (action?.status !== "processing") return null;
    return { ...Object.assign(action, { status, resultSummary }) };
  }

  async cancelAction(clientId: string, actionId: string, now: Date) {
    const action = this.findLive(clientId, actionId, now);
    return action ? { ...Object.assign(action, { status: "cancelled" as const }) } : null;
  }

  async cancelPendingActions(clientId: string) {
    for (const action of this.actions) {
      if (action.clientId === clientId && action.status === "pending") action.status = "cancelled";
    }
  }

  async markExpired(clientId: string, actionId: string) {
    const action = this.find(clientId, actionId);
    if (action?.status === "pending") action.status = "expired";
  }

  async failStaleActions(clientId: string, claimedBefore: Date, resultSummary: string) {
    for (const action of this.actions) {
      if (
        action.clientId === clientId &&
        action.status === "processing" &&
        action.processingAt! <= claimedBefore
      ) {
        Object.assign(action, { status: "failed", resultSummary });
      }
    }
  }

  async reserveDailyMessage(clientId: string, day: string, limit: number) {
    const count = this.usage.get(`${clientId}:${day}`) ?? 0;
    if (count >= limit) return null;
    this.usage.set(`${clientId}:${day}`, count + 1);
    return count + 1;
  }

  async releaseDailyMessage(clientId: string, day: string) {
    this.usage.set(`${clientId}:${day}`, (this.usage.get(`${clientId}:${day}`) ?? 1) - 1);
  }

  async getDailyCount(clientId: string, day: string) {
    return this.usage.get(`${clientId}:${day}`) ?? 0;
  }

  private find(clientId: string, actionId: string) {
    return this.actions.find(a => a.id === actionId && a.clientId === clientId);
  }

  private findLive(clientId: string, actionId: string, now: Date) {
    const action = this.find(clientId, actionId);
    return action?.status === "pending" && action.expiresAt > now ? action : undefined;
  }

  private nextId() {
    return (++this.sequence).toString(16).padStart(24, "0");
  }
}
