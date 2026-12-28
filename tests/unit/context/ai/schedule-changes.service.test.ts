import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AiRequestedOperation } from "../../../../src/context/ai/entities/ai.entity";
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

const enroll = (scheduleId: string): AiRequestedOperation => ({ type: "enroll", scheduleId });
const unenroll = (scheduleId: string): AiRequestedOperation => ({ type: "unenroll", scheduleId });

describe("ScheduleChangesService", () => {
  let context: ReturnType<typeof createScheduleContext>;
  let service: ScheduleChangesService;

  beforeEach(() => {
    // Sunday 12:00 in Montevideo: every slot of the week can still be cancelled.
    vi.useFakeTimers({ now: new Date("2026-12-20T15:00:00Z"), toFake: ["Date"] });
    vi.spyOn(console, "log").mockImplementation(() => undefined);
    context = createScheduleContext();
    service = new ScheduleChangesService(
      context.schedulesService,
      context.clientRepository,
      context.planRepository,
    );
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const reject = (operations: AiRequestedOperation[], message: string | RegExp) =>
    expect(service.validate(CLIENT_ID, operations)).rejects.toThrow(message);

  describe("validate", () => {
    it("describes valid operations without changing any schedule", async () => {
      const operations = await service.validate(CLIENT_ID, [enroll(MONDAY_8)]);

      expect(operations).toEqual([
        { type: "enroll", scheduleId: MONDAY_8, summary: "Alta: Lunes de 08:00 a 09:00" },
      ]);
      expect(context.repository.assignClientToSchedule).not.toHaveBeenCalled();
    });

    it("rejects a disabled schedule", async () => {
      context.repository.get(MONDAY_8).disabled = true;
      await reject([enroll(MONDAY_8)], /deshabilitado/);
    });

    it("rejects a full schedule", async () => {
      context.repository.get(MONDAY_8).clients = ["a", "b"];
      await reject([enroll(MONDAY_8)], /No quedan cupos/);
    });

    it("rejects a disabled client, even to unenroll", async () => {
      context.repository.get(MONDAY_8).clients = [CLIENT_ID];
      context.client.disabled = true;
      await reject([unenroll(MONDAY_8)], /cuenta está deshabilitada/);
    });

    it("requires available days to enroll but not to unenroll", async () => {
      context.repository.get(MONDAY_8).clients = [CLIENT_ID];
      context.client.availableDays = 0;
      await reject([enroll(FRIDAY_8)], /días disponibles/);
      await expect(service.validate(CLIENT_ID, [unenroll(MONDAY_8)])).resolves.toHaveLength(1);
    });

    it("rejects a second slot on the same day", async () => {
      context.repository.get(MONDAY_8).clients = [CLIENT_ID];
      await reject([enroll(MONDAY_19)], /un turno por día/);
    });

    it("rejects two new slots on the same day", async () => {
      await reject([enroll(MONDAY_8), enroll(MONDAY_19)], /un turno por día/);
    });

    it("evaluates the weekly limit on the final state", async () => {
      context.plan.days = 1;
      context.repository.get(MONDAY_8).clients = [CLIENT_ID];
      await reject([enroll(FRIDAY_8)], /hasta 1 turnos/);
      await expect(
        service.validate(CLIENT_ID, [enroll(FRIDAY_8), unenroll(MONDAY_8)]),
      ).resolves.toHaveLength(2);
    });

    it("rejects enrolling without a plan", async () => {
      context.client.planId = undefined;
      await reject([enroll(MONDAY_8)], /plan asignado/);
    });

    it("rejects repeated, unknown, already taken and not taken schedules", async () => {
      context.repository.get(MONDAY_8).clients = [CLIENT_ID];
      await reject([], /cantidad/);
      await reject([enroll(FRIDAY_8), enroll(FRIDAY_8)], /más de una vez/);
      await reject([enroll("not-an-id")], /no existe/);
      await reject([enroll("64b0000000000000000000ff")], /no existe/);
      await reject([enroll(MONDAY_8)], /Ya estás anotado/);
      await reject([unenroll(FRIDAY_8)], /No estás anotado/);
    });

    it("applies the client cancellation limit in Montevideo time", async () => {
      context.repository.get(WEDNESDAY_8).clients = [CLIENT_ID];
      // Wednesday 06:59 in Montevideo is before the limit; 07:00 is not.
      vi.setSystemTime(new Date("2026-12-23T09:59:00Z"));
      await expect(service.validate(CLIENT_ID, [unenroll(WEDNESDAY_8)])).resolves.toHaveLength(1);
      vi.setSystemTime(new Date("2026-12-23T10:00:00Z"));
      await reject([unenroll(WEDNESDAY_8)], /ya pasó/);
    });
  });

  describe("execute", () => {
    beforeEach(() => {
      context.repository.get(MONDAY_8).clients = [CLIENT_ID];
    });

    const clientsOf = (id: string) => context.repository.get(id).clients;

    it("swaps two slots of the same day", async () => {
      const result = await service.execute(CLIENT_ID, [enroll(MONDAY_19), unenroll(MONDAY_8)]);

      expect(result.status).toBe("confirmed");
      expect(result.resultSummary).toContain("Alta: Lunes de 19:00 a 20:00");
      expect(clientsOf(MONDAY_8)).toEqual([]);
      expect(clientsOf(MONDAY_19)).toEqual([CLIENT_ID]);
    });

    it("takes the new slot before giving up the old one on different days", async () => {
      await service.execute(CLIENT_ID, [unenroll(MONDAY_8), enroll(FRIDAY_8)]);

      const [assigned] = context.repository.assignClientToSchedule.mock.invocationCallOrder;
      const [removed] = context.repository.deleteClientFromSchedule.mock.invocationCallOrder;
      expect(assigned).toBeLessThan(removed);
      expect(clientsOf(FRIDAY_8)).toEqual([CLIENT_ID]);
      expect(clientsOf(MONDAY_8)).toEqual([]);
    });

    it("keeps the origin untouched when the destination is no longer valid", async () => {
      clientsOf(MONDAY_19).push("a", "b");

      const result = await service.execute(CLIENT_ID, [unenroll(MONDAY_8), enroll(MONDAY_19)]);

      expect(result.status).toBe("failed");
      expect(result.resultSummary).toMatch(/No hicimos ningún cambio.*No quedan cupos/);
      expect(context.repository.deleteClientFromSchedule).not.toHaveBeenCalled();
      expect(clientsOf(MONDAY_8)).toEqual([CLIENT_ID]);
    });

    it("restores the origin when the destination fills up during execution", async () => {
      // null is what the guarded update returns when another client won the last spot.
      context.repository.assignClientToSchedule.mockResolvedValueOnce(null);

      const result = await service.execute(CLIENT_ID, [unenroll(MONDAY_8), enroll(MONDAY_19)]);

      expect(result.status).toBe("failed");
      expect(result.resultSummary).toContain("Tus horarios quedaron como estaban.");
      expect(clientsOf(MONDAY_8)).toEqual([CLIENT_ID]);
      expect(clientsOf(MONDAY_19)).toEqual([]);
    });

    it("undoes a write that was applied but reported an error", async () => {
      context.repository.assignClientToSchedule.mockImplementationOnce(async (id: string) => {
        clientsOf(id).push(CLIENT_ID);
        throw new Error("connection reset");
      });

      const result = await service.execute(CLIENT_ID, [unenroll(MONDAY_8), enroll(MONDAY_19)]);

      expect(result.status).toBe("failed");
      expect(result.resultSummary).not.toContain("connection reset");
      expect(clientsOf(MONDAY_8)).toEqual([CLIENT_ID]);
      expect(clientsOf(MONDAY_19)).toEqual([]);
    });

    it("restores cancelled slots of a client without available days", async () => {
      context.client.availableDays = 0;
      clientsOf(FRIDAY_8).push(CLIENT_ID);
      context.repository.deleteClientFromSchedule
        .mockImplementationOnce(async (id: string) => {
          context.repository.get(id).clients = [];
          return context.repository.get(id);
        })
        .mockRejectedValueOnce(new Error("db down"));

      const result = await service.execute(CLIENT_ID, [unenroll(MONDAY_8), unenroll(FRIDAY_8)]);

      expect(result.status).toBe("failed");
      expect(result.resultSummary).toContain("Tus horarios quedaron como estaban.");
      expect(clientsOf(MONDAY_8)).toEqual([CLIENT_ID]);
      expect(clientsOf(FRIDAY_8)).toEqual([CLIENT_ID]);
    });

    it("says so when the rollback also fails", async () => {
      context.repository.assignClientToSchedule.mockResolvedValue(null as never);

      const result = await service.execute(CLIENT_ID, [unenroll(MONDAY_8), enroll(MONDAY_19)]);

      expect(result.status).toBe("failed");
      expect(result.resultSummary).toContain("perdiste el turno de Lunes de 08:00 a 09:00");
      expect(result.resultSummary).not.toContain("quedaron como estaban");
    });

    it("says so when the final state cannot be verified", async () => {
      context.repository.assignClientToSchedule.mockImplementationOnce(async () => {
        context.repository.getSchedulesByUserId.mockRejectedValue(new Error("db down"));
        throw new Error("db down");
      });

      const result = await service.execute(CLIENT_ID, [unenroll(MONDAY_8), enroll(MONDAY_19)]);

      expect(result.resultSummary).toContain("No pudimos verificar");
    });

    it("never touches other clients", async () => {
      clientsOf(MONDAY_8).push(OTHER_CLIENT_ID);

      await service.execute(CLIENT_ID, [unenroll(MONDAY_8)]);

      expect(clientsOf(MONDAY_8)).toEqual([OTHER_CLIENT_ID]);
    });
  });
});
