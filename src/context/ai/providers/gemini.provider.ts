import type { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';

import { DEFAULT_GEMINI_MODEL } from '../ai.constants';
import type { AiCompletionRequest } from './ai-provider';
import { ChatCompletionsProvider } from './chat-completions.provider';

const GEMINI_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta/openai/';

type JsonSchema = Record<string, any>;

/** The SDK also reads OPENAI_* variables; none of them may reach Google. */
class GeminiClient extends OpenAI {
  constructor(apiKey: string | undefined) {
    super({
      // Never undefined: the SDK would fall back to OPENAI_API_KEY.
      apiKey: apiKey ?? '',
      baseURL: GEMINI_BASE_URL,
      adminAPIKey: null,
      organization: null,
      project: null,
      webhookSecret: null,
      // The caller owns the time budget; hidden retries would exceed it.
      maxRetries: 0,
      logLevel: 'off',
    });
    // Only OPENAI_CUSTOM_HEADERS can have set these.
    this._options.defaultHeaders = undefined;
  }

  /** Google may wrap the error body in an array, which the SDK cannot read. */
  protected override makeStatusError(
    ...[status, error, message, headers]: Parameters<OpenAI['makeStatusError']>
  ) {
    return super.makeStatusError(status, Array.isArray(error) ? error[0] : error, message, headers);
  }
}

/** Gemini through Google's OpenAI-compatible endpoint. */
export class GeminiProvider extends ChatCompletionsProvider {
  constructor(configService: ConfigService) {
    super(configService, {
      name: 'gemini',
      apiKeyVariable: 'GEMINI_API_KEY',
      modelVariable: 'GEMINI_MODEL',
      defaultModel: DEFAULT_GEMINI_MODEL,
    });
  }

  protected createClient(apiKey: string | undefined): OpenAI {
    return new GeminiClient(apiKey);
  }

  /**
   * `store` and `strict` are not documented for this endpoint. There is no output
   * cap because thinking tokens count towards it and could leave an empty answer;
   * Google recommends lowering the thinking level instead.
   */
  protected buildParams({ tools }: AiCompletionRequest) {
    return {
      tools: tools.map(({ name, description, parameters }) => ({
        type: 'function' as const,
        function: { name, description, ...toGeminiParameters(parameters) },
      })),
      reasoning_effort: 'low' as const,
    };
  }

  /**
   * Carries the thought signature. Gemini 3 and later reject the next request of
   * the tool loop when it is missing, so it goes back exactly as received.
   */
  protected override readMetadata(call: object): unknown {
    return (call as { extra_content?: unknown }).extra_content;
  }

  protected override writeMetadata(metadata: unknown): object {
    return metadata === undefined ? {} : { extra_content: metadata };
  }
}

/** Functions without arguments omit `parameters`. */
function toGeminiParameters(schema: JsonSchema): { parameters?: JsonSchema } {
  return Object.keys(schema.properties ?? {}).length > 0 ? { parameters: toOpenApiSchema(schema) } : {};
}

/**
 * Google documents function parameters as an OpenAPI subset, without union types.
 * Nullable properties, which strict mode requires, become optional instead.
 */
function toOpenApiSchema({ additionalProperties: _, ...schema }: JsonSchema): JsonSchema {
  const result: JsonSchema = { ...schema };
  if (Array.isArray(schema.type)) {
    result.type = schema.type.find((type: string) => type !== 'null');
  }
  if (schema.enum) {
    result.enum = schema.enum.filter((value: unknown) => value !== null);
  }
  if (schema.items) {
    result.items = toOpenApiSchema(schema.items);
  }
  if (schema.properties) {
    result.properties = Object.fromEntries(
      Object.entries<JsonSchema>(schema.properties).map(([key, value]) => [key, toOpenApiSchema(value)]),
    );
    result.required = (schema.required ?? []).filter((key: string) => {
      const { type } = schema.properties[key];
      return !(Array.isArray(type) && type.includes('null'));
    });
    if (result.required.length === 0) {
      delete result.required;
    }
  }
  return result;
}
