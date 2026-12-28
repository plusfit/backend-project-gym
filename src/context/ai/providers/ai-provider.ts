export interface AiToolCall {
  id: string;
  name: string;
  /** Raw JSON produced by the model. Untrusted. */
  arguments: string;
  /** Opaque provider data that must be sent back with this call. Never log or expose it. */
  providerMetadata?: unknown;
}

export type AiProviderMessage =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; toolCalls?: AiToolCall[] }
  | { role: 'tool'; content: string; toolCallId: string };

export interface AiToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
}

export interface AiCompletionRequest {
  messages: AiProviderMessage[];
  tools: AiToolDefinition[];
  /** When false the model must answer with text. */
  allowTools: boolean;
  timeoutMs: number;
}

export interface AiCompletion {
  content: string;
  toolCalls: AiToolCall[];
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
}

/** `code` is safe to log and store: it never carries message contents. */
export class AiProviderError extends Error {
  constructor(
    readonly code: string,
    /** The same call may work if repeated right away. */
    readonly transient = false,
  ) {
    super(`AI provider error: ${code}`);
    this.name = 'AiProviderError';
  }
}

export abstract class AiProvider {
  abstract readonly name: string;
  abstract readonly model: string;
  abstract isConfigured(): boolean;
  abstract complete(request: AiCompletionRequest): Promise<AiCompletion>;
}
