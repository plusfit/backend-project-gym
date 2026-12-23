import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GymAccessService } from "../../../../src/context/gym-access/gym-access.service";
import { client, setup } from "../notification-campaigns/in-memory-campaigns";

const NOW = new Date("2026-12-21T15:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const STAFF = { id: "admin-1", name: "Staff" };

function gymAccess(member: any, campaignsService: any) {
  const notificationsRepository = { deletePendingByClientId: vi.fn(async () => undefined) };
  const service = new GymAccessService(
    { create: vi.fn(async () => ({})) } as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    campaignsService,
    notificationsRepository as never,
    {} as never,
  );
  const internals = service as any;
  vi.spyOn(internals, "validateClient").mockResolvedValue({ isValid: true, client: { ...member, planId: undefined } });
  vi.spyOn(internals, "checkDailyAccess").mockResolvedValue({ allowed: true });
  const operational = vi.spyOn(internals, "validateOperationalAccess").mockResolvedValue({ allowed: true });
  vi.spyOn(internals, "getCurrentScheduleInfo").mockResolvedValue(null);
  vi.spyOn(internals, "updateClientStats").mockResolvedValue({ ...member, consecutiveDays: 1, weeklyAttendance: 1 });
  vi.spyOn(internals, "checkForRewards").mockResolvedValue(null);
  vi.spyOn(internals, "mapClientData").mockReturnValue({});
  return { enter: () => service.validateAccess({ cedula: "1234567" } as never), operational, notificationsRepository };
}

describe("Inactivity campaigns when a member returns to the gym", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("removes the member from every open inactivity campaign, keeping the others and the counts", async () => {
    const ana = client({ name: "Ana", phone: "099000400" });
    const beto = client({ name: "Beto", phone: "099000401" });
    const { service, repository } = setup([ana, beto]);
    const today = await service.appendToAutomaticCampaign("inactivity" as any, [ana, beto]);
    const older = await service.appendToAutomaticCampaign("inactivity" as any, [ana], {
      now: new Date(NOW.getTime() - 15 * DAY),
    });

    const response = await gymAccess(ana, service).enter();

    expect(response.authorize).toBe(true);
    const detail = await service.detail(today.campaign!.id);
    expect(detail.campaign.counts).toEqual({ total: 2, sent: 0, pending: 1, removed: 1 });
    expect(detail.recipients.map((r) => [r.name, r.status])).toEqual([["Ana", "removed"], ["Beto", "pending"]]);
    expect(detail.recipients[0].attempts.at(-1)).toEqual({
      at: NOW,
      by: { id: "system", name: "Sistema" },
      action: "removed",
    });
    expect((await service.detail(older.campaign!.id)).recipients[0].status).toBe("removed");
    expect(repository.recipients).toHaveLength(3);
  });

  it("leaves sent recipients, closed, manual and other automatic campaigns untouched", async () => {
    const ana = client({ name: "Ana", phone: "099000410" });
    const { service, repository } = setup([ana]);
    const sent = await service.appendToAutomaticCampaign("inactivity" as any, [ana]);
    await service.markSent(sent.campaign!.id, repository.recipients[0]._id, STAFF);
    const closed = await service.appendToAutomaticCampaign("inactivity" as any, [ana], {
      now: new Date(NOW.getTime() - DAY),
    });
    await service.close(closed.campaign!.id);
    await service.appendToAutomaticCampaign("birthday" as any, [ana]);
    await service.create(
      { title: "Te extrañamos", reason: "inactivity", messageTemplate: "Hola {nombre}", clientIds: [ana._id] } as any,
      STAFF,
    );
    const before = structuredClone(repository.recipients);

    await gymAccess(ana, service).enter();

    expect(before.map((r) => r.status)).toEqual(["sent", "pending", "pending", "pending"]);
    expect(repository.recipients).toEqual(before);
  });

  it("keeps the member in the campaign when access is denied", async () => {
    const ana = client({ phone: "099000420" });
    const { service, repository } = setup([ana]);
    await service.appendToAutomaticCampaign("inactivity" as any, [ana]);
    const access = gymAccess(ana, service);
    access.operational.mockResolvedValue({ allowed: false, response: { authorize: false } });

    await access.enter();

    expect(repository.recipients[0].status).toBe("pending");
  });

  it("still authorizes access and purges legacy notifications when the campaign update fails", async () => {
    const ana = client({ phone: "099000430" });
    const removeReturnedClient = vi.fn(async () => {
      throw new Error("database down");
    });
    const access = gymAccess(ana, { appendToAutomaticCampaign: vi.fn(), removeReturnedClient });

    const response = await access.enter();

    expect(removeReturnedClient).toHaveBeenCalledWith(ana._id);
    expect(response.authorize).toBe(true);
    expect(access.notificationsRepository.deletePendingByClientId).toHaveBeenCalledWith(ana._id);
  });
});
