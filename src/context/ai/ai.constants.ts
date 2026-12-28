export const DEFAULT_ASSISTANT_NAME = 'Asistente Plusfit';
export const DEFAULT_DAILY_MESSAGE_LIMIT = 40;
export const DEFAULT_OPENAI_MODEL = 'gpt-4o-mini';
export const DEFAULT_GEMINI_MODEL = 'gemini-3.8-flash';

export const MAX_MESSAGE_LENGTH = 1000;
/** Messages of the current conversation sent to the model as context. */
export const CONTEXT_MESSAGES = 15;
/** Messages of the current conversation returned to the app. */
export const HISTORY_MESSAGES = 100;

export const MAX_TOOL_ITERATIONS = 4;
export const MAX_TOOL_CALLS_PER_ITERATION = 6;
/**
 * Total time a chat turn may spend, shared by all model calls. vercel.json sets
 * no maxDuration, so this stays far below Vercel's documented 300 s default.
 */
export const CHAT_BUDGET_MS = 25_000;
/**
 * A failed model call is repeated once per turn, inside the same budget: only when
 * it failed fast and there is still time for a normal answer after the wait.
 */
export const RETRY_FAST_FAILURE_MS = 5000;
export const RETRY_MIN_WAIT_MS = 500;
export const RETRY_MAX_WAIT_MS = 1000;
export const RETRY_MIN_BUDGET_MS = 8000;
export const MAX_COMPLETION_TOKENS = 1500;

export const ACTION_TTL_MS = 5 * 60 * 1000;
/** A claim older than this belongs to an instance that died while executing. */
export const STALE_PROCESSING_MS = 2 * 60 * 1000;
export const MAX_OPERATIONS_PER_ACTION = 14;

export const UNVERIFIED_RESULT_SUMMARY =
  'No pudimos verificar si el cambio se completó. Revisá tus horarios antes de volver a intentarlo.';
