import OpenAI from 'openai';

const TRANSIENT_STATUSES = new Set<number | undefined>([500, 502, 503, 504]);

/**
 * Turns an SDK error into a code that is safe to log and store. Provider messages
 * may echo the conversation or part of the key, so their text is only inspected.
 */
export function describeProviderError(error: unknown): string {
  const { name, status } = error as { name?: string; status?: number };
  const type = (error as object | null)?.constructor?.name ?? name ?? 'Unknown';
  return `${getReason(error)} [${[type, status].filter(Boolean).join(':')}]`;
}

/** Rate limits and timeouts are excluded: repeating those calls would make things worse. */
export function isTransientProviderError(error: unknown): boolean {
  return (
    getReason(error) === 'connection_failed' ||
    (error instanceof OpenAI.APIError && TRANSIENT_STATUSES.has(error.status))
  );
}

function getReason(error: unknown): string {
  if (
    error instanceof OpenAI.APIConnectionTimeoutError ||
    error instanceof OpenAI.APIUserAbortError ||
    ['AbortError', 'TimeoutError'].includes((error as Error | null)?.name ?? '')
  ) {
    return 'timeout';
  }
  if (error instanceof OpenAI.APIConnectionError) {
    return 'connection_failed';
  }
  if (!(error instanceof OpenAI.APIError)) {
    return 'unexpected_error';
  }

  switch (error.status) {
    case 429:
      return error.code === 'insufficient_quota' ? 'quota_exhausted' : 'rate_limited';
    case 402:
      return 'quota_exhausted';
    case 401:
      return 'invalid_api_key';
    case 403:
      return 'permission_denied';
    case 404:
      return 'model_not_found';
    case 400:
      // Gemini can report a bad key as a 400.
      return /api[ _]key/i.test(error.message) ? 'invalid_api_key' : 'invalid_request';
    default:
      return (error.status ?? 0) >= 500 ? 'provider_unavailable' : 'request_rejected';
  }
}
