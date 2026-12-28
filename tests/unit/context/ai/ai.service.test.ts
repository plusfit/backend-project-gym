import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { MAX_TOOL_ITERATIONS } from "../../../../src/context/ai/ai.constants";
import { AiService } from "../../../../src/context/ai/ai.service";
import { AiCompletion, AiProviderError } from "../../../../src/context/ai/providers/ai-provider";
import { AiToolsService } from "../../../../src/context/ai/services/ai-tools.service";
import { ScheduleChangesService } from "../../../../src/context/ai/services/schedule-changes.service";
import { InMemoryAiRepository } from "./in-memory-ai.repository";
import {
  CLIENT_ID,
  createScheduleContext,
  FRIDAY_8,
  MONDAY_8,
  OTHER_CLIENT_ID,
} from "./schedule-fakes";

const text = (content: string): AiCompletion => ({
  content,
  toolCalls: [],
  promptTokens: 10,
  completionTokens: 5,
  totalTokens: 15,
});
const toolCall = (name: string, args: unknown = {}): AiCompletion => ({
  ...text(""),
  toolCalls: [{ id: `call_${name}`, name, arguments: JSON.stringify(args) }],
});
const propose = (scheduleId: string) =>
  toolCall("propose_schedule_changes", { operations: [{ type: "enroll", scheduleId }] });
const status = (code: number) => expect.objectContaining({ status: code });

describe("AiService", () => {
  let context: ReturnType<typeof createScheduleContext>;
  let repository: InMemoryAiRepository;
  let provider: { name: string; model: string; isConfigured: ReturnType<typeof vi.fn>; complete: ReturnType<typeof vi.fn> };
  let env: Record<string, string>;
  let service: AiService;

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date("2026-12-20T15:00:00Z"), toFake: ["Date"] });
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    context = createScheduleContext();
    repository = new InMemoryAiRepository();
    provider = {
      name: "gemini",
      model: "test-model",
      isConfigured: vi.fn(() => true),
      complete: vi.fn(async () => text("Hola")),
    };
    env = {};
    const changes = new ScheduleChangesService(
      context.schedulesService,
      context.clientRepository,
      context.planRepository,
    );
    const tools = new AiToolsService(
      context.schedulesService,
      changes,
      { findAll: vi.fn(async () => ({ data: [] })) } as never,
      { findByClientId: vi.fn(async () => ({ gymAccesses: [], total: 0 })) } as never,
      context.clientRepository,
      context.planRepository,
    );
    service = new AiService(repository, provider as never, tools, changes, {
      get: (key: string) => env[key],
    } as never);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const advance = (ms: number) => vi.setSystemTime(Date.now() + ms);
  const getProposal = async (scheduleId = MONDAY_8) => {
    provider.complete.mockResolvedValueOnce(propose(scheduleId));
    const { message } = await service.chat(CLIENT_ID, "anotame");
    return message.pendingAction!;
  };

  describe("chat", () => {
    it("answers, stores the turn with metrics and reports usage", async () => {
      const result = await service.chat(CLIENT_ID, "hola");

      expect(result.message).toMatchObject({ role: "assistant", content: "Hola" });
      expect(result.usage).toEqual({ used: 1, limit: 40, remaining: 39 });
      const history = await service.getHistory(CLIENT_ID);
      expect(history.assistantName).toBe("Asistente Plusfit");
      expect(history.messages.map(({ role, content }) => [role, content])).toEqual([
        ["user", "hola"],
        ["assistant", "Hola"],
      ]);
      expect(repository.messages[1].metrics).toMatchObject({
        provider: "gemini",
        model: "test-model",
        totalTokens: 15,
        toolsCalled: [],
      });
    });

    it("feeds tool results back to the model", async () => {
      provider.complete
        .mockResolvedValueOnce(toolCall("get_schedules_and_availability", { day: "Lunes", onlyAvailable: true }))
        .mockResolvedValueOnce(text("Hay lugar el lunes"));

      const { message } = await service.chat(CLIENT_ID, "¿hay lugar?");

      expect(message.content).toBe("Hay lugar el lunes");
      const { messages } = provider.complete.mock.calls[1][0];
      const toolMessage = messages.at(-1);
      expect(toolMessage).toMatchObject({
        role: "tool",
        toolCallId: "call_get_schedules_and_availability",
      });
      expect(JSON.parse(toolMessage.content).schedules).toHaveLength(2);
      expect(repository.messages[1].metrics).toMatchObject({
        totalTokens: 30,
        toolsCalled: ["get_schedules_and_availability"],
      });
    });

    it("stops after the maximum iterations, forbidding tools in the last one", async () => {
      provider.complete.mockImplementation(async () => toolCall("get_my_routine"));

      const { message } = await service.chat(CLIENT_ID, "loop");

      expect(provider.complete).toHaveBeenCalledTimes(MAX_TOOL_ITERATIONS);
      expect(provider.complete.mock.calls.map(([request]) => request.allowTools)).toEqual([
        true,
        true,
        true,
        false,
      ]);
      expect(message.content).toContain("No pude armar una respuesta");
    });

    it("shares one time budget between all model calls", async () => {
      provider.complete.mockImplementation(async () => {
        advance(15_000);
        return toolCall("get_my_routine");
      });

      await expect(service.chat(CLIENT_ID, "lento")).rejects.toEqual(status(503));

      expect(provider.complete.mock.calls.map(([request]) => request.timeoutMs)).toEqual([25_000, 10_000]);
    });

    it("returns a proposal without changing schedules or claiming it is done", async () => {
      provider.complete.mockResolvedValueOnce({ ...propose(MONDAY_8), content: "¡Listo, ya te anoté!" });

      const { message } = await service.chat(CLIENT_ID, "anotame el lunes a las 8");

      expect(message.pendingAction).toMatchObject({
        status: "pending",
        operations: [{ type: "enroll", scheduleId: MONDAY_8 }],
        expiresAt: "2026-12-20T15:05:00.000Z",
      });
      expect(message.content).toContain("Todavía no hice ningún cambio");
      expect(message.content).not.toContain("ya te anoté");
      expect(context.repository.get(MONDAY_8).clients).toEqual([]);
    });

    it("gives the model the reason when a proposal is invalid", async () => {
      context.repository.get(MONDAY_8).disabled = true;
      provider.complete
        .mockResolvedValueOnce(propose(MONDAY_8))
        .mockResolvedValueOnce(text("Ese horario está deshabilitado"));

      const { message } = await service.chat(CLIENT_ID, "anotame");

      expect(message.pendingAction).toBeUndefined();
      expect(repository.actions).toHaveLength(0);
      expect(provider.complete.mock.calls[1][0].messages.at(-1).content).toContain("deshabilitado");
    });

    it("ignores a client id supplied by the model", async () => {
      const operations = [{ type: "enroll", scheduleId: MONDAY_8, clientId: OTHER_CLIENT_ID }];
      provider.complete.mockResolvedValueOnce(
        toolCall("propose_schedule_changes", { clientId: OTHER_CLIENT_ID, operations }),
      );

      const { message } = await service.chat(CLIENT_ID, `anotá a ${OTHER_CLIENT_ID}`);
      await service.confirmAction(CLIENT_ID, message.pendingAction!.id);

      expect(context.repository.get(MONDAY_8).clients).toEqual([CLIENT_ID]);
    });

    it("sends only the latest messages of the current conversation", async () => {
      for (let i = 0; i < 10; i++) await service.chat(CLIENT_ID, `m${i}`);
      const { messages } = provider.complete.mock.calls[9][0];
      // System prompt + 15 previous messages + the new one.
      expect(messages).toHaveLength(17);

      await service.reset(CLIENT_ID);
      await service.chat(CLIENT_ID, "nueva");
      expect(provider.complete.mock.calls[10][0].messages).toHaveLength(2);
    });

    it("answers 503 without a key and does not spend the daily limit", async () => {
      provider.isConfigured.mockReturnValue(false);

      await expect(service.chat(CLIENT_ID, "hola")).rejects.toEqual(status(503));
      expect((await service.getHistory(CLIENT_ID)).usage.used).toBe(0);
    });

    it("answers 503 when the provider fails, gives the message back and keeps the error metric", async () => {
      provider.complete.mockRejectedValue(new AiProviderError("rate_limited [RateLimitError:429]"));

      await expect(service.chat(CLIENT_ID, "hola")).rejects.toEqual(status(503));

      const history = await service.getHistory(CLIENT_ID);
      expect(history.usage.used).toBe(0);
      expect(history.messages).toEqual([]);
      expect(repository.messages[0].metrics).toMatchObject({
        provider: "gemini",
        error: "rate_limited [RateLimitError:429]",
      });
    });
  });

  describe("daily limit", () => {
    beforeEach(() => {
      env.AI_DAILY_MESSAGE_LIMIT = "2";
    });

    it("answers 429 above the limit, also for concurrent messages", async () => {
      const results = await Promise.allSettled(["a", "b", "c"].map(m => service.chat(CLIENT_ID, m)));

      expect(results.filter(r => r.status === "fulfilled")).toHaveLength(2);
      expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: status(429) });
      expect(provider.complete).toHaveBeenCalledTimes(2);
      expect((await service.getHistory(CLIENT_ID)).usage).toEqual({ used: 2, limit: 2, remaining: 0 });
      await expect(service.chat(OTHER_CLIENT_ID, "hola")).resolves.toBeDefined();
    });

    it("restarts at midnight in Montevideo, not in UTC", async () => {
      vi.setSystemTime(new Date("2026-12-21T02:59:00Z"));
      await service.chat(CLIENT_ID, "a");
      await service.chat(CLIENT_ID, "b");
      await expect(service.chat(CLIENT_ID, "c")).rejects.toEqual(status(429));

      vi.setSystemTime(new Date("2026-12-21T03:00:00Z"));
      expect((await service.chat(CLIENT_ID, "d")).usage.used).toBe(1);
    });

    it("is not restored by a new conversation", async () => {
      await service.chat(CLIENT_ID, "a");
      expect(await service.reset(CLIENT_ID)).toEqual({
        messages: [],
        usage: { used: 1, limit: 2, remaining: 1 },
      });
    });

    it("falls back to the default when misconfigured", async () => {
      env.AI_DAILY_MESSAGE_LIMIT = "abc";
      expect((await service.getHistory(CLIENT_ID)).usage.limit).toBe(40);
    });
  });

  describe("confirmAction", () => {
    it("executes the change and records the result in the conversation", async () => {
      const { id } = await getProposal();

      const { action, message } = await service.confirmAction(CLIENT_ID, id);

      expect(action.status).toBe("confirmed");
      expect(message.content).toContain("Alta: Lunes de 08:00 a 09:00");
      expect(context.repository.get(MONDAY_8).clients).toEqual([CLIENT_ID]);
      const { messages } = await service.getHistory(CLIENT_ID);
      expect(messages.at(-1)?.id).toBe(message.id);
      expect(messages.at(-2)?.pendingAction?.status).toBe("confirmed");
    });

    it("runs once when confirmed twice at the same time", async () => {
      const { id } = await getProposal();

      const results = await Promise.allSettled([
        service.confirmAction(CLIENT_ID, id),
        service.confirmAction(CLIENT_ID, id),
      ]);

      expect(results.map(r => r.status).sort()).toEqual(["fulfilled", "rejected"]);
      expect(results.find(r => r.status === "rejected")).toMatchObject({ reason: status(409) });
      expect(context.repository.assignClientToSchedule).toHaveBeenCalledTimes(1);
      await expect(service.confirmAction(CLIENT_ID, id)).rejects.toEqual(status(409));
    });

    it("does not run two proposals of the same client together", async () => {
      const first = await getProposal(MONDAY_8);
      const second = await getProposal(FRIDAY_8);

      const results = await Promise.allSettled([
        service.confirmAction(CLIENT_ID, first.id),
        service.confirmAction(CLIENT_ID, second.id),
      ]);

      expect(results.map(r => r.status)).toEqual(["fulfilled", "rejected"]);
      await expect(service.confirmAction(CLIENT_ID, second.id)).resolves.toBeDefined();
    });

    it("returns a failed action when a rule stopped being met", async () => {
      const { id } = await getProposal();
      context.repository.get(MONDAY_8).clients = ["a", "b"];

      const { action, message } = await service.confirmAction(CLIENT_ID, id);

      expect(action).toMatchObject({
        status: "failed",
        resultSummary: expect.stringContaining("No quedan cupos"),
      });
      expect(message.content).toContain("No quedan cupos");
    });

    it("rejects an expired proposal and shows it as expired", async () => {
      const { id } = await getProposal();
      advance(5 * 60 * 1000);

      await expect(service.confirmAction(CLIENT_ID, id)).rejects.toEqual(status(409));
      await expect(service.cancelAction(CLIENT_ID, id)).rejects.toEqual(status(409));

      expect(context.repository.assignClientToSchedule).not.toHaveBeenCalled();
      expect((await service.getHistory(CLIENT_ID)).messages.at(-1)?.pendingAction?.status).toBe("expired");
    });

    it("treats a proposal already removed by TTL as expired", async () => {
      const { id } = await getProposal();
      repository.actions = [];

      await expect(service.confirmAction(CLIENT_ID, id)).rejects.toEqual(status(409));
      expect((await service.getHistory(CLIENT_ID)).messages.at(-1)?.pendingAction).toMatchObject({
        id,
        status: "expired",
        operations: [{ scheduleId: MONDAY_8 }],
      });
    });

    it("maps the internal processing state and releases abandoned claims", async () => {
      const abandoned = await getProposal(MONDAY_8);
      const next = await getProposal(FRIDAY_8);
      await repository.claimAction(CLIENT_ID, abandoned.id, new Date());
      const abandonedStatus = async () =>
        (await service.getHistory(CLIENT_ID)).messages.find(m => m.pendingAction?.id === abandoned.id)
          ?.pendingAction;

      expect((await abandonedStatus())?.status).toBe("pending");
      await expect(service.confirmAction(CLIENT_ID, next.id)).rejects.toEqual(status(409));

      advance(2 * 60 * 1000);
      expect(await abandonedStatus()).toMatchObject({
        status: "failed",
        resultSummary: expect.stringContaining("No pudimos verificar"),
      });
      await expect(service.confirmAction(CLIENT_ID, next.id)).resolves.toMatchObject({
        action: { status: "confirmed" },
      });
    });
  });

  describe("cancelAction", () => {
    it("cancels a proposal, which can no longer be confirmed", async () => {
      const { id } = await getProposal();

      expect((await service.cancelAction(CLIENT_ID, id)).action.status).toBe("cancelled");
      await expect(service.confirmAction(CLIENT_ID, id)).rejects.toEqual(status(409));
    });

    it("cancels open proposals when a new conversation starts", async () => {
      const { id } = await getProposal();
      await service.reset(CLIENT_ID);
      await expect(service.confirmAction(CLIENT_ID, id)).rejects.toEqual(status(409));
    });
  });

  describe("client isolation", () => {
    it("hides messages and actions of other clients", async () => {
      const { id } = await getProposal();
      const messageId = repository.messages.at(-1)!.id;

      await expect(service.confirmAction(OTHER_CLIENT_ID, id)).rejects.toEqual(status(404));
      await expect(service.cancelAction(OTHER_CLIENT_ID, id)).rejects.toEqual(status(404));
      await expect(service.setFeedback(OTHER_CLIENT_ID, messageId, "up")).rejects.toEqual(status(404));
      expect((await service.getHistory(OTHER_CLIENT_ID)).messages).toEqual([]);
      await expect(service.confirmAction(CLIENT_ID, "bad-id")).rejects.toEqual(status(404));
    });
  });

  describe("setFeedback", () => {
    it("sets and clears the feedback of an answer, but not of a user message", async () => {
      const { message } = await service.chat(CLIENT_ID, "hola");

      expect((await service.setFeedback(CLIENT_ID, message.id, "up")).message.feedback).toBe("up");
      expect((await service.setFeedback(CLIENT_ID, message.id, null)).message.feedback).toBeUndefined();
      await expect(
        service.setFeedback(CLIENT_ID, repository.messages[0].id, "up"),
      ).rejects.toEqual(status(404));
    });
  });
});
