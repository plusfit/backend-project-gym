import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import OpenAI from 'openai';

import { DEFAULT_OPENAI_MODEL, MAX_COMPLETION_TOKENS } from '../ai.constants';
import {
  AiCompletion,
  AiCompletionRequest,
  AiProvider,
  AiProviderError,
  AiProviderMessage,
} from './ai-provider';

@Injectable()
export class OpenAiProvider extends AiProvider {
  private client?: OpenAI;

  constructor(private readonly configService: ConfigService) {
    super();
  }

  isConfigured(): boolean {
    return Boolean(this.apiKey);
  }

  async complete({ messages, tools, allowTools, timeoutMs }: AiCompletionRequest): Promise<AiCompletion> {
    try {
      const completion = await this.getClient().chat.completions.create(
        {
          model: this.configService.get<string>('OPENAI_MODEL')?.trim() || DEFAULT_OPENAI_MODEL,
          messages: messages.map(message => this.toOpenAiMessage(message)),
          tools: tools.map(tool => ({
            type: 'function' as const,
            function: { ...tool, strict: true },
          })),
          tool_choice: allowTools ? 'auto' : 'none',
          max_completion_tokens: MAX_COMPLETION_TOKENS,
          store: false,
        },
        // `timeout` only covers the wait for headers; the signal also bounds the body.
        { timeout: timeoutMs, signal: AbortSignal.timeout(timeoutMs) },
      );

      const message = completion.choices[0]?.message;
      return {
        content: message?.content?.trim() ?? '',
        toolCalls: (message?.tool_calls ?? []).flatMap(call =>
          call.type === 'function'
            ? [{ id: call.id, name: call.function.name, arguments: call.function.arguments }]
            : [],
        ),
        promptTokens: completion.usage?.prompt_tokens ?? 0,
        completionTokens: completion.usage?.completion_tokens ?? 0,
        totalTokens: completion.usage?.total_tokens ?? 0,
      };
    } catch (error) {
      // Provider messages may echo the conversation, so only name and status survive.
      const { name, status } = error as { name?: string; status?: number };
      const constructorName = (error as object | null)?.constructor?.name;
      throw new AiProviderError([constructorName ?? name ?? 'Unknown', status].filter(Boolean).join(':'));
    }
  }

  private get apiKey(): string | undefined {
    return this.configService.get<string>('OPENAI_API_KEY')?.trim();
  }

  /** Created on first use: the SDK throws without a key and the app must still boot. */
  private getClient(): OpenAI {
    this.client ??= new OpenAI({
      apiKey: this.apiKey,
      // The caller owns the time budget; hidden retries would exceed it.
      maxRetries: 0,
      logLevel: 'off',
    });
    return this.client;
  }

  private toOpenAiMessage(message: AiProviderMessage): OpenAI.Chat.ChatCompletionMessageParam {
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
        })),
      };
    }
    return { role: message.role, content: message.content };
  }
}
