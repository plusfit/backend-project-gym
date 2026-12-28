import nock from "nock";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiService } from "../../../../src/context/ai/ai.service";
import { GeminiProvider } from "../../../../src/context/ai/providers/gemini.provider";
import { AI_TOOLS } from "../../../../src/context/ai/services/ai-tools.service";
import { InMemoryAiRepository } from "./in-memory-ai.repository";
import { completion, createConfig, readRequest, respond } from "./provider-fakes";
import { CLIENT_ID } from "./schedule-fakes";

const URL = "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions";
const signed = (signature: string) => ({ google: { thought_signature: signature } });
const toolCall = (id: string, name: string, extra?: object) => ({
  id,
  type: "function",
  function: { name, arguments: "{}" },
  ...(extra && { extra_content: extra }),
});

describe("GeminiProvider", () => {
  const fetchMock = vi.fn();
  const config = createConfig({ GEMINI_API_KEY: "gemini-key", OPENAI_API_KEY: "openai-key" });
  const request = {
    messages: [{ role: "user" as const, content: "secreto" }],
    tools: AI_TOOLS,
    allowTools: true,
    timeoutMs: 1000,
  };
  const complete = (overrides = {}) => new GeminiProvider(config).complete({ ...request, ...overrides });
  const failure = async (body: unknown, status: number) => {
    fetchMock.mockResolvedValue(respond(body, status));
    return complete().then(
      () => "",
      (error: { code: string }) => error.code,
    );
  };

  beforeEach(() => {
    nock.disableNetConnect();
    vi.stubGlobal("fetch", fetchMock);
    fetchMock.mockReset();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    nock.enableNetConnect();
  });

  it("needs only the Gemini key", () => {
    expect(new GeminiProvider(createConfig({ OPENAI_API_KEY: "x" })).isConfigured()).toBe(false);
    expect(new GeminiProvider(createConfig({ GEMINI_API_KEY: "x" })).isConfigured()).toBe(true);
    expect(new GeminiProvider(createConfig({ GEMINI_MODEL: "gemini-helium" })).model).toBe("gemini-helium");
  });

  it("sends nothing from OPENAI_* variables to Google", async () => {
    vi.stubEnv("OPENAI_BASE_URL", "https://elsewhere.example/v1");
    vi.stubEnv("OPENAI_API_KEY", "leak-key");
    vi.stubEnv("OPENAI_ADMIN_KEY", "leak-admin");
    vi.stubEnv("OPENAI_ORG_ID", "leak-org");
    vi.stubEnv("OPENAI_PROJECT_ID", "leak-project");
    vi.stubEnv("OPENAI_CUSTOM_HEADERS", "X-Custom: leak-header\nAuthorization: Bearer leak-auth");
    fetchMock.mockResolvedValue(respond(completion({ content: "ok" })));

    await complete();

    const sent = readRequest(fetchMock.mock.calls[0]);
    expect(sent.url).toBe(URL);
    expect(sent.headers.authorization).toBe("Bearer gemini-key");
    expect(JSON.stringify(sent)).not.toMatch(/leak-|openai-key/);
  });

  it("sends only parameters documented by Google", async () => {
    fetchMock.mockResolvedValue(respond(completion({ content: "ok" })));

    await complete({ allowTools: false });

    const { body } = readRequest(fetchMock.mock.calls[0]);
    expect(Object.keys(body).sort()).toEqual([
      "messages",
      "model",
      "reasoning_effort",
      "tool_choice",
      "tools",
    ]);
    expect(body).toMatchObject({
      model: "gemini-3.8-flash",
      reasoning_effort: "low",
      tool_choice: "none",
    });
  });

  it("converts strict schemas to the OpenAPI subset", async () => {
    fetchMock.mockResolvedValue(respond(completion({ content: "ok" })));

    await complete();

    const { tools } = readRequest(fetchMock.mock.calls[0]).body;
    expect(JSON.stringify(tools)).not.toMatch(/additionalProperties|null|strict/);
    const parametersOf = (name: string) =>
      tools.find((tool: any) => tool.function.name === name).function.parameters;
    expect(parametersOf("get_my_routine")).toBeUndefined();
    expect(parametersOf("get_schedules_and_availability")).toMatchObject({
      properties: { day: { type: "string" }, onlyAvailable: { type: "boolean" } },
    });
    expect(parametersOf("get_schedules_and_availability").required).toBeUndefined();
    expect(parametersOf("propose_schedule_changes")).toMatchObject({
      required: ["operations"],
      properties: { operations: { type: "array", items: { required: ["type", "scheduleId"] } } },
    });
  });

  it("returns thought signatures through a multi-step tool loop without storing them", async () => {
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    fetchMock
      .mockResolvedValueOnce(
        respond(
          completion({
            tool_calls: [
              toolCall("a1", "get_my_plan_status", signed("SIG_A")),
              // Only the first parallel call is signed. This one also has no id.
              toolCall("", "get_my_routine"),
            ],
          }),
        ),
      )
      .mockResolvedValueOnce(
        respond(completion({ tool_calls: [toolCall("b1", "recommend_schedules", signed("SIG_B"))] })),
      )
      .mockResolvedValueOnce(respond(completion({ content: "Te quedan 37 días" })));
    const repository = new InMemoryAiRepository();
    const tools = { run: vi.fn(async () => ({ output: "{}" })) };
    const service = new AiService(repository, new GeminiProvider(config), tools as never, {} as never, config);

    const result = await service.chat(CLIENT_ID, "hola");

    expect(result.message.content).toBe("Te quedan 37 días");
    const sent = readRequest(fetchMock.mock.calls[2]).body.messages.slice(2);
    expect(sent.map(({ role }: any) => role)).toEqual(["assistant", "tool", "tool", "assistant", "tool"]);
    expect(sent[0].tool_calls[0]).toEqual(toolCall("a1", "get_my_plan_status", signed("SIG_A")));
    expect(sent[0].tool_calls[1]).not.toHaveProperty("extra_content");
    expect(sent[0].tool_calls[1].id).toMatch(/^call_.+/);
    expect(sent[2].tool_call_id).toBe(sent[0].tool_calls[1].id);
    expect(sent[3].tool_calls[0].extra_content).toEqual(signed("SIG_B"));

    expect(JSON.stringify([result, repository.messages, stdout.mock.calls])).not.toContain("SIG_");
    expect(repository.messages[1].metrics).toMatchObject({
      provider: "gemini",
      model: "gemini-3.8-flash",
      totalTokens: 30,
    });
  });

  it("answers 503 on a provider 429 and gives the daily message back", async () => {
    const stdout = vi.spyOn(process.stdout, "write").mockImplementation(() => true);
    const stderr = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    fetchMock.mockResolvedValue(respond({ error: { message: "quota for secreto" } }, 429));
    const service = new AiService(
      new InMemoryAiRepository(),
      new GeminiProvider(config),
      {} as never,
      {} as never,
      config,
    );

    await expect(service.chat(CLIENT_ID, "secreto")).rejects.toMatchObject({ status: 503 });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect((await service.getHistory(CLIENT_ID)).usage.used).toBe(0);
    const logged = JSON.stringify([...stdout.mock.calls, ...stderr.mock.calls]);
    expect(logged).toContain("rate_limited");
    expect(logged).not.toMatch(/secreto|gemini-key/);
  });

  it("tells a bad key apart from other failures without leaking the message", async () => {
    const badKey = { error: { code: 400, message: "API key not valid: gemini-key", status: "INVALID_ARGUMENT" } };
    await expect(failure(badKey, 400)).resolves.toBe("invalid_api_key [BadRequestError:400]");
    await expect(failure([badKey], 400)).resolves.toBe("invalid_api_key [BadRequestError:400]");
    await expect(failure({ error: { message: "x" } }, 401)).resolves.toBe(
      "invalid_api_key [AuthenticationError:401]",
    );
    await expect(failure({ error: { message: "missing a thought_signature" } }, 400)).resolves.toBe(
      "invalid_request [BadRequestError:400]",
    );
    await expect(failure({ error: { message: "x" } }, 404)).resolves.toMatch(/^model_not_found/);
    await expect(failure({ error: { message: "x" } }, 503)).resolves.toMatch(/^provider_unavailable/);
  });
});
