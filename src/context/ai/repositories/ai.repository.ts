import type {
  AiActionRecord,
  AiFeedback,
  AiMessageRecord,
  AiOperation,
} from '../entities/ai.entity';

/** Every lookup is scoped by the authenticated client's id. */
export abstract class AiRepository {
  abstract getEpoch(clientId: string): Promise<number>;
  abstract startNewEpoch(clientId: string): Promise<number>;

  abstract saveMessages(messages: Omit<AiMessageRecord, 'id'>[]): Promise<AiMessageRecord[]>;
  /** Latest messages of an epoch, oldest first, without failed turns. */
  abstract listMessages(clientId: string, epoch: number, limit: number): Promise<AiMessageRecord[]>;
  abstract setFeedback(
    clientId: string,
    messageId: string,
    feedback: AiFeedback | null,
  ): Promise<AiMessageRecord | null>;
  abstract hasMessageForAction(clientId: string, actionId: string): Promise<boolean>;

  abstract createAction(
    clientId: string,
    operations: AiOperation[],
    expiresAt: Date,
  ): Promise<AiActionRecord>;
  abstract findAction(clientId: string, actionId: string): Promise<AiActionRecord | null>;
  abstract findActions(clientId: string, actionIds: string[]): Promise<AiActionRecord[]>;
  /**
   * Atomically moves a live pending action to processing. Returns null when the
   * action is not claimable and 'busy' when another one of the client is running.
   */
  abstract claimAction(
    clientId: string,
    actionId: string,
    now: Date,
  ): Promise<AiActionRecord | 'busy' | null>;
  abstract finishAction(
    clientId: string,
    actionId: string,
    status: 'confirmed' | 'failed',
    resultSummary: string,
  ): Promise<AiActionRecord | null>;
  abstract cancelAction(clientId: string, actionId: string, now: Date): Promise<AiActionRecord | null>;
  abstract cancelPendingActions(clientId: string): Promise<void>;
  abstract markExpired(clientId: string, actionId: string, now: Date): Promise<void>;
  abstract failStaleActions(clientId: string, claimedBefore: Date, resultSummary: string): Promise<void>;

  /** Atomically takes one message of the day. Returns null when the limit is reached. */
  abstract reserveDailyMessage(clientId: string, day: string, limit: number): Promise<number | null>;
  abstract releaseDailyMessage(clientId: string, day: string): Promise<void>;
  abstract getDailyCount(clientId: string, day: string): Promise<number>;
}
