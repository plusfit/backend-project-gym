import { SCHEDULE_CRON_OPTIONS } from "@nestjs/schedule/dist/schedule.constants";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ClientsService } from "../../../../src/context/clients/clients.service";
import { GymAccessService } from "../../../../src/context/gym-access/gym-access.service";
import { InactivityCheckService } from "../../../../src/context/notifications/services/inactivity-check.service";

const NOW = new Date("2026-12-21T15:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const CLIENT_ID = "64b0000000000000000000a1";

/**
 * Legacy notification cleanups that campaigns must not change: the daily
 * two-week purge, the pending purge on gym entry and the cascade on client delete.
 */
describe("Legacy notification cleanup", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("deletes notifications older than two weeks every day at midnight, Montevideo time", async () => {
    const stored = [
      { _id: "old", createdAt: new Date(NOW.getTime() - 15 * DAY) },
      { _id: "recent", createdAt: new Date(NOW.getTime() - 13 * DAY) },
    ];
    const notificationsService = {
      findAllWithoutPagination: vi.fn(async () => stored),
      remove: vi.fn(async () => ({ message: "ok" })),
    };
    const service = new InactivityCheckService({} as never, notificationsService as never, {} as never, {} as never);

    await service.deleteOldNotifications();

    expect(notificationsService.remove.mock.calls).toEqual([["old"]]);
    expect(Reflect.getMetadata(SCHEDULE_CRON_OPTIONS, InactivityCheckService.prototype.deleteOldNotifications)).toMatchObject({
      cronTime: "0 0 * * *",
      timeZone: "America/Montevideo",
    });
  });

  it("deletes the client's pending notifications after a successful gym entry", async () => {
    const notificationsRepository = { deletePendingByClientId: vi.fn(async () => undefined) };
    const gymAccessRepository = { create: vi.fn(async () => ({})) };
    const service = new GymAccessService(
      gymAccessRepository as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      { appendToAutomaticCampaign: vi.fn() } as never,
      notificationsRepository as never,
      {} as never,
    );
    const client = { _id: { toString: () => CLIENT_ID }, userInfo: { name: "Ana" }, planId: undefined };
    const internals = service as any;
    vi.spyOn(internals, "validateClient").mockResolvedValue({ isValid: true, client });
    vi.spyOn(internals, "checkDailyAccess").mockResolvedValue({ allowed: true });
    vi.spyOn(internals, "validateOperationalAccess").mockResolvedValue({ allowed: true });
    vi.spyOn(internals, "getCurrentScheduleInfo").mockResolvedValue(null);
    vi.spyOn(internals, "updateClientStats").mockResolvedValue({ ...client, consecutiveDays: 1, weeklyAttendance: 1 });
    vi.spyOn(internals, "checkForRewards").mockResolvedValue(null);
    vi.spyOn(internals, "mapClientData").mockReturnValue({});

    const response = await service.validateAccess({ cedula: "1234567" } as never);

    expect(response.authorize).toBe(true);
    expect(notificationsRepository.deletePendingByClientId).toHaveBeenCalledWith(CLIENT_ID);
  });

  it("deletes all of a client's notifications when the client is deleted", async () => {
    const clientRepository = { removeClient: vi.fn(async () => true) };
    const schedulesService = { getAllSchedules: vi.fn(async () => []) };
    const notificationsService = { removeByClientId: vi.fn(async () => true) };
    const service = new ClientsService(
      clientRepository as never,
      {} as never,
      schedulesService as never,
      notificationsService as never,
    );
    vi.spyOn(service, "findOne").mockResolvedValue({ _id: CLIENT_ID } as never);

    await service.remove(CLIENT_ID);

    expect(clientRepository.removeClient).toHaveBeenCalledWith(CLIENT_ID);
    expect(notificationsService.removeByClientId).toHaveBeenCalledWith(CLIENT_ID);
  });
});
