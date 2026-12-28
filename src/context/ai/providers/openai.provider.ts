import type { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';

import { DEFAULT_OPENAI_MODEL, MAX_COMPLETION_TOKENS } from '../ai.constants';
import type { AiCompletionRequest } from './ai-provider';
import { ChatCompletionsProvider } from './chat-completions.provider';

const OPENAI_BASE_URL = 'https://api.openai.com/v1';

export class OpenAiProvider extends ChatCompletionsProvider {
  constructor(configService: ConfigService) {
    super(configService, {
      name: 'openai',
      apiKeyVariable: 'OPENAI_API_KEY',
      modelVariable: 'OPENAI_MODEL',
      defaultModel: DEFAULT_OPENAI_MODEL,
    });
  }

  protected createClient(apiKey: string | undefined): OpenAI {
    return new OpenAI({
      apiKey,
      baseURL: OPENAI_BASE_URL,
      // The caller owns the time budget; hidden retries would exceed it.
      maxRetries: 0,
      logLevel: 'off',
    });
  }

  protected buildParams({ tools }: AiCompletionRequest) {
    return {
      tools: tools.map(tool => ({
        type: 'function' as const,
        function: { ...tool, strict: true },
      })),
      max_completion_tokens: MAX_COMPLETION_TOKENS,
      store: false,
    };
  }
}
