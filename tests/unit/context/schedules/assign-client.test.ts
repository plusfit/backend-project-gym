import { BadRequestException, NotFoundException } from "@nestjs/common";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { MongoScheduleRepository } from "../../../../src/context/schedules/repositories/mongo-schedule.repository";
import { SchedulesService } from "../../../../src/context/schedules/schedules.service";

const SCHEDULE_ID = "64b000000000000000000001";

describe("assignClientToSchedule", () => {
  let schedule: { _id: string; day: string; maxCount: number; clients: string[] };
  let repository: Record<string, Mock>;
  let clients: Record<string, Mock>;
  let service: SchedulesService;

  beforeEach(() => {
    schedule = { _id: SCHEDULE_ID, day: "Lunes", maxCount: 2, clients: ["a"] };
    repository = {
      findById: vi.fn(async () => schedule),
      getSchedulesByUserId: vi.fn(async () => []),
      assignClientToSchedule: vi.fn(async () => schedule),
    };
    clients = { getClientAvailableDays: vi.fn(async () => ({ availableDays: 1 })) };
    service = new SchedulesService(repository, {} as never, clients);
  });

  const assign = (ids = ["b"]) => service.assignClientToSchedule(SCHEDULE_ID, { clients: ids });

  it("returns the updated schedule", async () => {
    await expect(assign()).resolves.toBe(schedule);
    expect(repository.assignClientToSchedule).toHaveBeenCalledWith(SCHEDULE_ID, { clients: ["b"] });
  });

  it("keeps the existing rejections", async () => {
    await expect(assign(["b", "c"])).rejects.toThrow("El horario ha alcanzado su capacidad máxima");
    clients.getClientAvailableDays.mockResolvedValueOnce({ availableDays: 0 });
    await expect(assign()).rejects.toThrow("no tiene días disponibles");
    repository.getSchedulesByUserId.mockResolvedValueOnce([{ day: "Lunes" }]);
    await expect(assign()).rejects.toThrow("ya tiene un horario asignado para el día Lunes");
    repository.findById.mockResolvedValueOnce(null);
    await expect(assign()).rejects.toBeInstanceOf(NotFoundException);
    expect(repository.assignClientToSchedule).not.toHaveBeenCalled();
  });

  it("rejects when another request took the last spot after the checks", async () => {
    repository.assignClientToSchedule.mockResolvedValue(null);
    await expect(assign()).rejects.toBeInstanceOf(BadRequestException);
  });

  it("restores a slot without available days, keeping every other rule", async () => {
    clients.getClientAvailableDays.mockResolvedValue({ availableDays: 0 });
    const restore = () => service.restoreClientToSchedule(SCHEDULE_ID, "b");

    await expect(restore()).resolves.toBe(schedule);
    expect(repository.assignClientToSchedule).toHaveBeenCalledWith(SCHEDULE_ID, { clients: ["b"] });
    // The normal path stays closed.
    await expect(assign()).rejects.toThrow("no tiene días disponibles");

    repository.assignClientToSchedule.mockResolvedValueOnce(null);
    await expect(restore()).rejects.toThrow("ya no tiene cupo");
    repository.getSchedulesByUserId.mockResolvedValueOnce([{ day: "Lunes" }]);
    await expect(restore()).rejects.toThrow("ya tiene un horario asignado");
    schedule.clients = ["a", "c"];
    await expect(restore()).rejects.toThrow("capacidad máxima");
  });

  it("checks capacity and duplicates inside the update itself", async () => {
    const findOneAndUpdate = vi.fn(() => ({ exec: vi.fn(async () => schedule) }));
    const mongoRepository = new MongoScheduleRepository({ findOneAndUpdate } as never);

    await mongoRepository.assignClientToSchedule(SCHEDULE_ID, { clients: ["b", "c"] });

    expect(findOneAndUpdate).toHaveBeenCalledWith(
      {
        _id: SCHEDULE_ID,
        clients: { $nin: ["b", "c"] },
        $expr: { $lte: [{ $add: [{ $size: "$clients" }, 2] }, "$maxCount"] },
      },
      { $push: { clients: { $each: ["b", "c"] } } },
      { new: true },
    );
  });
});
