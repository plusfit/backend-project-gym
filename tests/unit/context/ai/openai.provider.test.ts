import nock from "nock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiProviderError } from "../../../../src/context/ai/providers/ai-provider";
import { OpenAiProvider } from "../../../../src/context/ai/providers/openai.provider";

describe("OpenAiProvider", () => {
  const fetchMock = vi.fn();
  const request = {
    messages: [
      { role: "user" as const, content: "secreto" },
      { role: "assistant" as const, content: "", toolCalls: [{ id: "c1", name: "t", arguments: "{}" }] },
      { role: "tool" as const, content: "{}", toolCallId: "c1" },
    ],
    tools: [{ name: "t", description: "d", parameters: { type: "object" } }],
    allowTools: true,
    timeoutMs: 1000,
  };
  const createProvider = (env: Record<string, string>) =>
    new OpenAiProvider({ get: (key: string) => env[key] } as never);
  const respond = (body: unknown, status = 200) =>
    new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

  beforeEach(() => {
    nock.disableNetConnect();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    nock.enableNetConnect();
  });

  it("can be created without an API key", () => {
    expect(createProvider({}).isConfigured()).toBe(false);
    expect(createProvider({ OPENAI_API_KEY: "test" }).isConfigured()).toBe(true);
  });

  it("maps the request and the response of the official SDK", async () => {
    fetchMock.mockResolvedValue(
      respond({
        choices: [
          {
            message: {
              content: null,
              tool_calls: [{ id: "c2", type: "function", function: { name: "t", arguments: "{}" } }],
            },
          },
        ],
        usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 },
      }),
    );

    const completion = await createProvider({ OPENAI_API_KEY: "test" }).complete(request);

    expect(completion).toEqual({
      content: "",
      toolCalls: [{ id: "c2", name: "t", arguments: "{}" }],
      promptTokens: 7,
      completionTokens: 3,
      totalTokens: 10,
    });
    const body = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(body).toMatchObject({ model: "gpt-4o-mini", store: false, tool_choice: "auto" });
    expect(body.tools[0].function.strict).toBe(true);
    expect(body.messages[1].tool_calls[0].id).toBe("c1");
    expect(body.messages[2]).toEqual({ role: "tool", content: "{}", tool_call_id: "c1" });
  });

  it("does not retry and hides provider details", async () => {
    fetchMock.mockResolvedValue(respond({ error: { message: "bad: secreto" } }, 500));

    const error = await createProvider({ OPENAI_API_KEY: "test" })
      .complete(request)
      .catch((error_: unknown) => error_);

    expect(error).toBeInstanceOf(AiProviderError);
    expect((error as AiProviderError).code).toBe("InternalServerError:500");
    expect(String(error)).not.toContain("secreto");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("stops waiting when the time budget ends", async () => {
    fetchMock.mockImplementation(
      (_url: string, { signal }: RequestInit) =>
        new Promise((_resolve, reject) => {
          signal?.addEventListener("abort", () => reject(signal.reason));
        }),
    );
    await expect(
      createProvider({ OPENAI_API_KEY: "test" }).complete({ ...request, timeoutMs: 30 }),
    ).rejects.toBeInstanceOf(AiProviderError);
  });
});
