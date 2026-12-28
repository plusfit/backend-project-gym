import { Logger } from '@nestjs/common';
import type { ConfigService } from '@nestjs/config';

import { AiCompletion, AiProvider, AiProviderError } from './ai-provider';
import { GeminiProvider } from './gemini.provider';
import { OpenAiProvider } from './openai.provider';

const DEFAULT_PROVIDER = 'openai';
const PROVIDERS = new Map<string, new (configService: ConfigService) => AiProvider>([
  ['openai', OpenAiProvider],
  ['gemini', GeminiProvider],
]);

/** Used for an invalid AI_PROVIDER: the app boots and chat answers 503. */
class DisabledAiProvider extends AiProvider {
  readonly name = 'none';
  readonly model = 'none';

  isConfigured(): boolean {
    return false;
  }

  complete(): Promise<AiCompletion> {
    return Promise.reject(new AiProviderError('not_configured'));
  }
}

/**
 * Selects the provider once. There is no fallback to the other one: it would send
 * client data to a company nobody chose.
 */
export function createAiProvider(configService: ConfigService): AiProvider {
  const logger = new Logger('AiProvider');
  const selected = configService.get<string>('AI_PROVIDER')?.trim().toLowerCase() || DEFAULT_PROVIDER;
  const Provider = PROVIDERS.get(selected);
  if (!Provider) {
    // The value is not logged, in case a key was pasted in the wrong variable.
    logger.error(
      `AI_PROVIDER has an unknown value. Use one of: ${[...PROVIDERS.keys()].join(', ')}. The assistant is disabled.`,
    );
    return new DisabledAiProvider();
  }

  const provider = new Provider(configService);
  if (provider.isConfigured()) {
    logger.log(`Using ${provider.name} with model ${provider.model}`);
  } else {
    logger.warn(`The API key for ${provider.name} is not set. The assistant is disabled.`);
  }
  return provider;
}
