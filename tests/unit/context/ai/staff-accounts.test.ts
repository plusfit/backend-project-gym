import mongoose from "mongoose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiService } from "../../../../src/context/ai/ai.service";
import type { AiToolCall } from "../../../../src/context/ai/providers/ai-provider";
import { AI_TOOLS, AiToolsService, PROPOSAL_TOOL, ProposalDraft } from "../../../../src/context/ai/services/ai-tools.service";
import { ScheduleChangesService } from "../../../../src/context/ai/services/schedule-changes.service";
import { ClientSchema } from "../../../../src/context/clients/schemas/client.schema";
import { InMemoryAiRepository } from "./in-memory-ai.repository";
import { createConfig } from "./provider-fakes";
import {
  CLIENT_ID,
  createScheduleContext,
  FRIDAY_8,
  MONDAY_8,
  OTHER_CLIENT_ID,
  WEDNESDAY_8,
} from "./schedule-fakes";

const PLAN_ID = "64c000000000000000000001";
const CREDENTIALS = {
  password: "SECRET_hash",
  plainPassword: "SECRET_plain",
  refreshToken: "SECRET_token",
  userInfo: { name: "Ana", password: "SECRET_info" },
};
// Never connected: it only builds documents with the real schema.
const ClientModel = mongoose.createConnection().model("AiStaffClient", ClientSchema);

describe.each(["Trainer", "Admin"])("Assistant for a %s account", role => {
  let context: ReturnType<typeof createScheduleContext>;
  let tools: AiToolsService;
  let changes: ScheduleChangesService;

  const useAccount = (fields: object) => {
    const client = ClientModel.hydrate({ _id: CLIENT_ID, role, email: "a@b.c", ...CREDENTIALS, ...fields });
    context.clientRepository.getClientById.mockImplementation(async (id: string) =>
      id === CLIENT_ID ? client : null,
    );
    context.clientRepository.getClientAvailableDays.mockImplementation(async () => ({
      availableDays: client.availableDays ?? 0,
    }));
  };

  beforeEach(() => {
    // Sunday 12:00 in Montevideo: every slot of the week can still be cancelled.
    vi.useFakeTimers({ now: new Date("2026-12-20T15:00:00Z"), toFake: ["Date"] });
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    context = createScheduleContext();
    changes = new ScheduleChangesService(
      context.schedulesService,
      context.clientRepository,
      context.planRepository,
    );
    tools = new AiToolsService(
      context.schedulesService,
      changes,
      { findAll: vi.fn(async () => ({ data: [] })) } as never,
      { findByClientId: vi.fn(async () => ({ gymAccesses: [], total: 0 })) } as never,
      context.clientRepository,
      context.planRepository,
    );
    useAccount({ planId: null, routineId: null, availableDays: null });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const run = async (name: string, args: object = {}) => {
    const call = { id: "1", name, arguments: JSON.stringify(args) };
    const output =
      name === PROPOSAL_TOOL
        ? await tools.propose(CLIENT_ID, [call], new ProposalDraft())
        : await tools.run(CLIENT_ID, call);
    expect(output).not.toContain("SECRET_");
    return JSON.parse(output);
  };
  const propose = (type: string, scheduleId: string) =>
    run("propose_schedule_changes", { operations: [{ type, scheduleId }] });

  it("answers every question without plan, routine or available days", async () => {
    expect(await run("get_my_plan_status")).toMatchObject({ plan: null, availableDays: 0, lastPayments: [] });
    expect(await run("get_my_routine")).toEqual({ routine: null });
    expect(await run("get_schedules_and_availability")).toMatchObject({
      schedules: { length: 4 },
      mySchedules: [],
    });
    expect((await run("recommend_schedules")).recommendations).toHaveLength(4);
  });

  it("explains why it cannot enrol and never bypasses the rules", async () => {
    expect(await propose("enroll", MONDAY_8)).toEqual({
      ok: false,
      error: "No tenés días disponibles en tu membresía.",
    });

    useAccount({ availableDays: 10 });
    expect((await propose("enroll", MONDAY_8)).error).toMatch(/No tenés un plan asignado/);

    useAccount({ availableDays: 10, planId: PLAN_ID });
    context.repository.get(MONDAY_8).clients = [OTHER_CLIENT_ID, "x"];
    expect((await propose("enroll", MONDAY_8)).error).toMatch(/No quedan cupos/);
    context.repository.get(WEDNESDAY_8).disabled = true;
    expect((await propose("enroll", WEDNESDAY_8)).error).toMatch(/deshabilitado/);
    context.plan.days = 0;
    expect((await propose("enroll", FRIDAY_8)).error).toMatch(/hasta 0 turnos/);

    expect(context.repository.assignClientToSchedule).not.toHaveBeenCalled();
  });

  it("keeps the client cancellation limit, which staff can skip elsewhere", async () => {
    context.repository.get(WEDNESDAY_8).clients = [CLIENT_ID];
    vi.setSystemTime(new Date("2026-12-23T11:30:00Z"));

    expect((await propose("unenroll", WEDNESDAY_8)).error).toMatch(/límite para cancelar/);
  });

  it("follows the same rules as a client when the account has a plan", async () => {
    useAccount({ availableDays: 10, planId: PLAN_ID });

    expect(await propose("enroll", MONDAY_8)).toMatchObject({ ok: true, status: "awaiting_confirmation" });
    const result = await changes.execute(CLIENT_ID, [{ type: "enroll", scheduleId: MONDAY_8 }]);

    expect(result.status).toBe("confirmed");
    expect(context.repository.get(MONDAY_8).clients).toEqual([CLIENT_ID]);
  });

  it("has no access to other clients", async () => {
    context.repository.get(MONDAY_8).clients = [OTHER_CLIENT_ID];
    const other = { clientId: OTHER_CLIENT_ID, userId: OTHER_CLIENT_ID };

    for (const { name } of AI_TOOLS) {
      expect(JSON.stringify(await run(name, other))).not.toContain(OTHER_CLIENT_ID);
    }
    expect((await propose("unenroll", MONDAY_8)).error).toMatch(/No estás anotado/);

    const lookups = [
      ...context.clientRepository.getClientById.mock.calls,
      ...context.repository.getSchedulesByUserId.mock.calls,
    ];
    expect(new Set(lookups.flat())).toEqual(new Set([CLIENT_ID]));
    expect(context.repository.get(MONDAY_8).clients).toEqual([OTHER_CLIENT_ID]);
  });

  it("gives a clear chat answer, and a failed confirmation instead of an error", async () => {
    const call = (name: string, args: object): AiToolCall => ({ id: "1", name, arguments: JSON.stringify(args) });
    const usage = { promptTokens: 1, completionTokens: 1, totalTokens: 2 };
    const operations = [{ type: "enroll" as const, scheduleId: MONDAY_8, summary: "Alta" }];
    const complete = vi
      .fn()
      .mockResolvedValueOnce({
        content: "",
        toolCalls: [call("propose_schedule_changes", { operations })],
        ...usage,
      })
      .mockResolvedValueOnce({ content: "No tenés días disponibles", toolCalls: [], ...usage });
    const repository = new InMemoryAiRepository();
    const provider = { name: "fake", model: "fake", isConfigured: () => true, complete };
    const service = new AiService(repository, provider as never, tools, changes, createConfig({}));

    const { message } = await service.chat(CLIENT_ID, "Anotame el lunes a las 8");
    expect(message.content).toBe("No tenés días disponibles");
    expect(repository.actions).toEqual([]);
    expect(complete.mock.calls[1][0].messages.at(-1).content).toContain("No tenés días disponibles");

    // The account lost its days after the proposal was made.
    const own = await repository.createAction(CLIENT_ID, operations, new Date("2026-12-20T15:10:00Z"));
    const { action } = await service.confirmAction(CLIENT_ID, own.id);
    expect(action).toMatchObject({ status: "failed" });
    expect(context.repository.get(MONDAY_8).clients).toEqual([]);

    const foreign = await repository.createAction(OTHER_CLIENT_ID, operations, new Date("2026-12-20T15:10:00Z"));
    await expect(service.confirmAction(CLIENT_ID, foreign.id)).rejects.toMatchObject({ status: 404 });
    await expect(service.cancelAction(CLIENT_ID, foreign.id)).rejects.toMatchObject({ status: 404 });
  });
});

describe("Client schema used by the assistant", () => {
  it("selects by default what the tools read, and hides credentials", () => {
    const isHidden = (path: string) => ClientSchema.path(path).options.select === false;

    for (const path of [
      "planId",
      "routineId",
      "disabled",
      "availableDays",
      "weeklyAttendance",
      "consecutiveDays",
      "availablePoints",
    ]) {
      expect(isHidden(path), path).toBe(false);
    }
    for (const path of ["password", "plainPassword", "refreshToken", "userInfo.password"]) {
      expect(isHidden(path), path).toBe(true);
    }
  });
});
