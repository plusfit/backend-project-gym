import { BadRequestException } from "@nestjs/common";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { AI_TOOLS, AiToolsService, PROPOSAL_TOOL, ProposalDraft } from "../../../../src/context/ai/services/ai-tools.service";
import { ScheduleChangesService } from "../../../../src/context/ai/services/schedule-changes.service";
import {
  CLIENT_ID,
  createScheduleContext,
  FRIDAY_8,
  MONDAY_8,
  MONDAY_19,
  OTHER_CLIENT_ID,
  WEDNESDAY_8,
} from "./schedule-fakes";

describe("AiToolsService", () => {
  let context: ReturnType<typeof createScheduleContext>;
  let payments: { findAll: Mock };
  let accesses: { findByClientId: Mock };
  let service: AiToolsService;

  beforeEach(() => {
    context = createScheduleContext();
    payments = {
      findAll: vi.fn(async () => ({ data: [{ amount: 1500, clientName: "Juan", createdAt: new Date(0) }] })),
    };
    accesses = { findByClientId: vi.fn(async () => ({ gymAccesses: [], total: 0 })) };
    service = new AiToolsService(
      context.schedulesService,
      { validate: vi.fn() } as never,
      payments as never,
      accesses as never,
      context.clientRepository,
      context.planRepository,
    );
  });

  const run = async (name: string, args: unknown = {}) => {
    const call = { id: "1", name, arguments: JSON.stringify(args) };
    return JSON.parse(
      name === PROPOSAL_TOOL
        ? await service.propose(CLIENT_ID, [call], new ProposalDraft())
        : await service.run(CLIENT_ID, call),
    );
  };

  it("exposes strict schemas that never ask for a client id", () => {
    for (const { parameters } of AI_TOOLS) {
      expect(parameters.additionalProperties).toBe(false);
      expect(parameters.required).toEqual(Object.keys(parameters.properties as object));
    }
    expect(JSON.stringify(AI_TOOLS)).not.toMatch(/clientId/i);
  });

  it("lists enabled schedules with spots, without leaking other clients", async () => {
    context.repository.get(MONDAY_8).clients = [OTHER_CLIENT_ID, "x"];
    context.repository.get(WEDNESDAY_8).clients = [CLIENT_ID];
    context.repository.get(FRIDAY_8).disabled = true;

    const all = await run("get_schedules_and_availability", { day: null, onlyAvailable: true });
    expect(all.schedules.map((s: any) => [s.scheduleId, s.availableSpots, s.enrolled])).toEqual([
      [MONDAY_19, 2, false],
      [WEDNESDAY_8, 1, true],
    ]);
    expect(all.mySchedules).toHaveLength(1);
    expect(JSON.stringify(all)).not.toContain(OTHER_CLIENT_ID);

    const wednesday = await run("get_schedules_and_availability", { day: "Miercoles", onlyAvailable: null });
    expect(wednesday.schedules).toHaveLength(1);
  });

  it("recommends free days, closest to the usual hour first", async () => {
    context.repository.get(WEDNESDAY_8).clients = [CLIENT_ID];
    accesses.findByClientId.mockResolvedValue({
      gymAccesses: [{ successful: true, scheduleStartTime: "8" }],
      total: 1,
    });

    const { recommendations, usualStartHour } = await run("recommend_schedules", {
      preferredTime: null,
      days: null,
    });
    expect(usualStartHour).toBe(8);
    expect(recommendations.map((r: any) => r.scheduleId)).toEqual([MONDAY_8, FRIDAY_8, MONDAY_19]);

    const evening = await run("recommend_schedules", { preferredTime: "evening", days: ["Lunes"] });
    expect(evening.recommendations.map((r: any) => r.scheduleId)).toEqual([MONDAY_19]);
    expect(accesses.findByClientId).toHaveBeenCalledWith(CLIENT_ID, 1, expect.any(Number));
  });

  it("reads plan and payments of the authenticated client only", async () => {
    const result = await run("get_my_plan_status", { clientId: OTHER_CLIENT_ID });

    expect(result).toMatchObject({
      plan: { name: "Plan 3 días", maxWeeklySchedules: 3 },
      availableDays: 20,
      lastPayments: [{ amount: 1500 }],
    });
    expect(payments.findAll).toHaveBeenCalledWith(expect.objectContaining({ clientId: CLIENT_ID }));
    expect(context.clientRepository.getClientById).toHaveBeenCalledWith(CLIENT_ID);
  });

  it("returns the assigned routine or null", async () => {
    expect(await run("get_my_routine")).toEqual({ routine: null });

    context.client.routineId = "r1";
    context.clientRepository.getRoutineById.mockResolvedValue({
      name: "Fuerza",
      description: "d".repeat(500),
      subRoutines: [{ name: "Piernas", exercises: [{ name: "Sentadilla", series: 4, reps: 10 }] }],
    });
    const { routine } = await run("get_my_routine");
    expect(routine.description.length).toBeLessThan(310);
    expect(routine.subRoutines[0].exercises[0]).toEqual({ name: "Sentadilla", series: 4, reps: 10 });
  });

  it("turns failures into data without leaking details", async () => {
    expect(await run("drop_database")).toEqual({ ok: false, error: "Herramienta desconocida." });
    expect(await run("propose_schedule_changes", { operations: [{ type: "delete" }] })).toMatchObject({
      ok: false,
    });
    const invalid = await service.run(CLIENT_ID, { id: "1", name: "get_my_routine", arguments: "{oops" });
    expect(JSON.parse(invalid).ok).toBe(false);

    context.clientRepository.getClientById.mockRejectedValue(new Error("mongodb://secret"));
    expect(JSON.stringify(await run("get_my_routine"))).not.toContain("secret");
  });

  it("never forwards the text of an error raised by another service", async () => {
    const generic = { ok: false, error: "No se pudo obtener la información." };
    // PaymentsService wraps database errors in a BadRequestException.
    const wrapped = new BadRequestException("Error al obtener los pagos: connect ECONNREFUSED db.internal:27017");

    payments.findAll.mockRejectedValue(wrapped);
    expect(await run("get_my_plan_status")).toEqual(generic);

    context.repository.getSchedules.mockRejectedValue(wrapped);
    expect(await run("get_schedules_and_availability")).toEqual(generic);
    expect(await run("recommend_schedules")).toEqual(generic);
  });

  it("never forwards it from the validation of a proposal either", async () => {
    const changes = new ScheduleChangesService(
      context.schedulesService,
      context.clientRepository,
      context.planRepository,
    );
    service = new AiToolsService(
      context.schedulesService,
      changes,
      payments as never,
      accesses as never,
      context.clientRepository,
      context.planRepository,
    );
    context.planRepository.findOne.mockRejectedValue(new BadRequestException("db.internal:27017"));

    const operations = [{ type: "enroll", scheduleId: MONDAY_8 }];
    expect(await run("propose_schedule_changes", { operations })).toEqual({
      ok: false,
      error: "No se pudo obtener la información.",
    });
  });
});
