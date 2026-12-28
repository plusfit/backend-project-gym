export type AiRole = 'user' | 'assistant';
export type AiFeedback = 'up' | 'down';
export type AiOperationType = 'enroll' | 'unenroll';
export type AiActionStatus = 'pending' | 'confirmed' | 'cancelled' | 'expired' | 'failed';
/** `processing` is internal: it marks an action claimed by a confirm request. */
export type AiStoredActionStatus = AiActionStatus | 'processing';

export interface AiRequestedOperation {
  type: AiOperationType;
  scheduleId: string;
}

export interface AiOperation extends AiRequestedOperation {
  summary: string;
}

export interface AiTurnMetrics {
  /** Absent in turns stored before the provider became configurable. */
  provider?: string;
  model?: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  toolsCalled: string[];
  /** Failure that made the turn repeat a model call. Absent when there was no retry. */
  retriedError?: string;
  error?: string;
}

// ---------- Stored records ----------

export interface AiMessageRecord {
  id: string;
  clientId: string;
  role: AiRole;
  content: string;
  conversationEpoch: number;
  createdAt: Date;
  feedback?: AiFeedback;
  pendingActionId?: string;
  /** Copy of the proposal, so it still shows as expired once TTL removes the action. */
  proposal?: { operations: AiOperation[]; expiresAt: Date };
  metrics?: AiTurnMetrics;
}

export interface AiActionRecord {
  id: string;
  clientId: string;
  status: AiStoredActionStatus;
  operations: AiOperation[];
  expiresAt: Date;
  processingAt?: Date;
  resultSummary?: string;
}

// ---------- API contract ----------

export interface AiPendingActionView {
  id: string;
  status: AiActionStatus;
  operations: AiOperation[];
  expiresAt: string;
  resultSummary?: string;
}

export interface AiMessageView {
  id: string;
  role: AiRole;
  content: string;
  createdAt: string;
  feedback?: AiFeedback;
  pendingAction?: AiPendingActionView;
}

export interface AiUsageView {
  used: number;
  limit: number;
  remaining: number;
}
