import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { montevideoIsoWeek } from "../../../../src/context/notification-campaigns/campaign-period";
import { AUTOMATIC_CAMPAIGN_DEFAULTS } from "../../../../src/context/notification-campaigns/notification-campaigns.constants";
import { automaticPeriodKey } from "../../../../src/context/notification-campaigns/notification-campaigns.service";
import { OverduePaymentCampaignService } from "../../../../src/context/notification-campaigns/services/overdue-payment-campaign.service";
import { InactivityCheckService } from "../../../../src/context/notifications/services/inactivity-check.service";
import { client, setup } from "./in-memory-campaigns";

const NOW = new Date("2026-12-21T15:00:00.000Z"); // Monday, 12:00 in Montevideo
const DAY = 24 * 60 * 60 * 1000;
const daysAgo = (days: number) => new Date(NOW.getTime() - days * DAY);

/** Legacy notifications, read-only: anything but the two lookups would be a write. */
function legacyRepository(rows: { clientId: string; reason: string; createdAt: Date }[] = []) {
  return {
    rows,
    findClientIdsWithReason: vi.fn(async (reason: string, clientIds: string[], since: Date | null) =>
      [...new Set(rows.filter((r) => r.reason === reason && clientIds.includes(r.clientId) && (!since || r.createdAt >= since)).map((r) => r.clientId))],
    ),
  };
}

function generators(clients: any[], legacy = legacyRepository()) {
  const ctx = setup(clients);
  const notificationsService = { create: vi.fn(), findAllWithoutPagination: vi.fn(), remove: vi.fn() };
  const inactivity = new InactivityCheckService(
    ctx.clientModel as never,
    notificationsService as never,
    legacy as never,
    ctx.service,
  );
  return { ...ctx, inactivity, notificationsService, legacy };
}

function recipientsOf(repository: any, periodKey: string) {
  const campaign = repository.campaigns.find((c: any) => c.periodKey === periodKey);
  return campaign ? repository.recipients.filter((r: any) => r.campaignId === campaign._id).map((r: any) => r.clientId) : [];
}

describe("Automatic campaigns", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("period keys", () => {
    it("uses the Montevideo calendar day", () => {
      // 23:00 of Dec 21 in Montevideo is already Dec 22 in UTC.
      expect(automaticPeriodKey("birthday" as any, new Date("2026-12-22T02:00:00.000Z"))).toBe("birthday:2026-12-21");
      expect(automaticPeriodKey("inactivity" as any, NOW)).toBe("inactivity:2026-12-21");
    });

    it("uses the ISO year-week for overdue payments", () => {
      expect(automaticPeriodKey("overdue_payment" as any, NOW)).toBe("overdue_payment:2026-W52");
      expect(montevideoIsoWeek(new Date("2027-01-01T15:00:00.000Z"))).toBe("2026-W53");
      expect(montevideoIsoWeek(new Date("2027-01-04T15:00:00.000Z"))).toBe("2027-W01");
      // Sunday night in Montevideo still belongs to the week that ends.
      expect(montevideoIsoWeek(new Date("2026-12-28T02:00:00.000Z"))).toBe("2026-W52");
    });
  });

  describe("appendToAutomaticCampaign", () => {
    it("creates the campaign of the day with the reason's default message, then only appends", async () => {
      const ana = client({ name: "Ana", phone: "099000100" });
      const beto = client({ name: "Beto", phone: "099000101" });
      const { service, repository } = setup([ana, beto]);

      const first = await service.appendToAutomaticCampaign("weekly_goal" as any, [ana]);
      const second = await service.appendToAutomaticCampaign("weekly_goal" as any, [ana, beto]);
      const third = await service.appendToAutomaticCampaign("weekly_goal" as any, [beto]);

      expect(repository.campaigns).toHaveLength(1);
      expect(first.campaign).toMatchObject({
        title: AUTOMATIC_CAMPAIGN_DEFAULTS.weekly_goal.title,
        reason: "weekly_goal",
        source: "automatic",
        periodKey: "weekly_goal:2026-12-21",
        messageTemplate: AUTOMATIC_CAMPAIGN_DEFAULTS.weekly_goal.messageTemplate,
        filters: null,
        createdBy: null,
        status: "open",
      });
      expect([first.added, second.added, third.added]).toEqual([1, 1, 0]);
      expect(third.campaign?.counts).toEqual({ total: 2, sent: 0, pending: 2, removed: 0 });
      expect(repository.recipients[0].attempts).toEqual([
        { at: NOW, by: { id: "system", name: "Sistema" }, action: "added" },
      ]);
    });

    it("starts a new campaign the next day and skips clients without a valid phone", async () => {
      const ana = client({ phone: "099000110" });
      const nophone = client({ phone: null });
      const { service, repository } = setup([ana, nophone]);

      await service.appendToAutomaticCampaign("first_time" as any, [ana]);
      const next = await service.appendToAutomaticCampaign("first_time" as any, [ana, nophone], {
        now: new Date(NOW.getTime() + DAY),
      });

      expect(repository.campaigns.map((c) => c.periodKey)).toEqual(["first_time:2026-12-21", "first_time:2026-12-22"]);
      expect(next.added).toBe(1);
      expect(next.skipped).toEqual([{ clientId: nophone._id, name: "Cliente", reason: "no_phone" }]);
    });

    it("does not create a campaign when no client has a valid phone, and reports who was skipped", async () => {
      const nophone = client({ name: "Sin", phone: null });
      const invalid = client({ name: "Mal", phone: "123" });
      const { service, repository } = setup([nophone, invalid]);
      const warn = vi.spyOn((service as any).logger, "warn").mockImplementation(() => undefined);

      for (const reason of Object.keys(AUTOMATIC_CAMPAIGN_DEFAULTS)) {
        const result = await service.appendToAutomaticCampaign(reason as any, [nophone, invalid]);

        expect(result).toEqual({
          campaign: null,
          added: 0,
          skipped: [
            { clientId: nophone._id, name: "Sin", reason: "no_phone" },
            { clientId: invalid._id, name: "Mal", reason: "invalid_phone" },
          ],
        });
        expect(warn).toHaveBeenLastCalledWith(
          `${automaticPeriodKey(reason as any, NOW)}: 2 client(s) without a valid phone were not added`,
        );
      }
      expect(repository.campaigns).toEqual([]);
    });

    it("keeps the default texts with {nombre} for every automatic reason", () => {
      for (const defaults of Object.values(AUTOMATIC_CAMPAIGN_DEFAULTS)) {
        expect(defaults.messageTemplate).toContain("{nombre}");
      }
    });
  });

  describe("daily generators", () => {
    it("appends inactive clients to today's inactivity campaign, idempotently, without creating notifications", async () => {
      const inactive = client({ lastAccess: daysAgo(8), phone: "099000200" });
      const active = client({ lastAccess: daysAgo(2), phone: "099000201" });
      const disabled = client({ lastAccess: daysAgo(30), disabled: true, phone: "099000202" });
      const { inactivity, repository, notificationsService } = generators([inactive, active, disabled]);

      const first = await inactivity.manualCheck(NOW);
      const again = await inactivity.manualCheck(NOW);

      expect(first).toEqual({ inactiveClientsFound: 1, notificationsCreated: 1, errors: 0 });
      expect(again).toEqual({ inactiveClientsFound: 1, notificationsCreated: 0, errors: 0 });
      expect(recipientsOf(repository, "inactivity:2026-12-21")).toEqual([inactive._id]);
      expect(notificationsService.create).not.toHaveBeenCalled();
    });

    it("keeps the two-week inactivity rule across campaigns and legacy notifications", async () => {
      const inRecentCampaign = client({ lastAccess: daysAgo(40), phone: "099000210" });
      const inOldCampaign = client({ lastAccess: daysAgo(40), phone: "099000211" });
      const inRecentLegacy = client({ lastAccess: daysAgo(40), phone: "099000212" });
      const inOldLegacy = client({ lastAccess: daysAgo(40), phone: "099000213" });
      const legacy = legacyRepository([
        { clientId: inRecentLegacy._id, reason: "Inactividad", createdAt: daysAgo(13) },
        { clientId: inOldLegacy._id, reason: "Inactividad", createdAt: daysAgo(15) },
      ]);
      const { inactivity, repository, service } = generators(
        [inRecentCampaign, inOldCampaign, inRecentLegacy, inOldLegacy],
        legacy,
      );
      vi.setSystemTime(daysAgo(20));
      await service.appendToAutomaticCampaign("inactivity" as any, [inOldCampaign]);
      vi.setSystemTime(daysAgo(5));
      await service.appendToAutomaticCampaign("inactivity" as any, [inRecentCampaign]);
      vi.setSystemTime(NOW);

      const result = await inactivity.checkInactivity(NOW);

      expect(result).toEqual({ found: 4, added: 2, errors: 0 });
      expect(recipientsOf(repository, "inactivity:2026-12-21")).toEqual([inOldCampaign._id, inOldLegacy._id]);
      expect(legacy.findClientIdsWithReason).toHaveBeenCalledWith("Inactividad", expect.any(Array), daysAgo(14));
    });

    it("appends today's birthdays once per year", async () => {
      const birthday = client({ phone: "099000220", userInfo: { name: "Cumple", phone: "099000220", dateBirthday: new Date(1990, 11, 21) } });
      const greetedThisYear = client({ phone: "099000221", userInfo: { name: "Ya", phone: "099000221", dateBirthday: new Date(1985, 11, 21) } });
      const otherDay = client({ phone: "099000222", userInfo: { name: "Otro", phone: "099000222", dateBirthday: new Date(1990, 5, 1) } });
      const legacy = legacyRepository([{ clientId: greetedThisYear._id, reason: "Cumpleaños", createdAt: daysAgo(1) }]);
      const { inactivity, repository } = generators([birthday, greetedThisYear, otherDay], legacy);

      const result = await inactivity.checkBirthdays(NOW);

      expect(result).toEqual({ found: 2, added: 1, errors: 0 });
      expect(recipientsOf(repository, "birthday:2026-12-21")).toEqual([birthday._id]);
    });

    it("appends clients registered yesterday to the first-time campaign, once ever", async () => {
      const yesterday = new Date(NOW);
      yesterday.setDate(yesterday.getDate() - 1);
      const fresh = client({ createdAt: yesterday, phone: "099000230" });
      const welcomed = client({ createdAt: yesterday, phone: "099000231" });
      const old = client({ createdAt: daysAgo(10), phone: "099000232" });
      const legacy = legacyRepository([{ clientId: welcomed._id, reason: "Primera vez", createdAt: daysAgo(400) }]);
      const { inactivity, repository, service } = generators([fresh, welcomed, old], legacy);

      const result = await inactivity.checkFirstTimeClients(NOW);
      // Already welcomed via onboarding in an earlier campaign: not added again.
      await service.appendToAutomaticCampaign("first_time" as any, [old], { now: daysAgo(10) });
      const later = await inactivity.checkFirstTimeClients(NOW);

      expect(result).toEqual({ found: 2, added: 1, errors: 0 });
      expect(later).toEqual({ found: 2, added: 0, errors: 0 });
      expect(recipientsOf(repository, "first_time:2026-12-21")).toEqual([fresh._id]);
    });

    it("creates no empty inactivity campaign on consecutive nights for a client without a phone", async () => {
      const nophone = client({ lastAccess: daysAgo(9), phone: null });
      const { inactivity, repository } = generators([nophone]);

      const results = [
        await inactivity.checkInactivity(NOW),
        await inactivity.checkInactivity(new Date(NOW.getTime() + DAY)),
      ];

      expect(repository.campaigns).toEqual([]);
      expect(results).toEqual([
        { found: 1, added: 0, errors: 0 },
        { found: 1, added: 0, errors: 0 },
      ]);
    });

    it("runs inactivity, birthdays and first time from the daily cron", async () => {
      const inactive = client({ lastAccess: daysAgo(9), phone: "099000240" });
      const { inactivity, repository } = generators([inactive]);

      await inactivity.checkInactiveClients(NOW);

      expect(recipientsOf(repository, "inactivity:2026-12-21")).toEqual([inactive._id]);
    });
  });

  describe("weekly overdue payment campaign", () => {
    it("adds overdue enabled CLIENT-role clients to this ISO week's campaign, idempotently", async () => {
      const overdue = client({ name: "Debe", availableDays: 0, phone: "099000300" });
      const longOverdue = client({ name: "Debe mucho", availableDays: -5, phone: "099000301" });
      const paid = client({ availableDays: 3, phone: "099000302" });
      const disabled = client({ availableDays: -20, disabled: true, phone: "099000303" });
      const admin = client({ availableDays: 0, role: "Admin", phone: "099000304" });
      const { service, repository, clientModel } = setup([overdue, longOverdue, paid, disabled, admin]);
      const weekly = new OverduePaymentCampaignService(clientModel as never, service);

      const monday = await weekly.generateWeeklyCampaign(NOW);
      const rerun = await weekly.generateWeeklyCampaign(new Date(NOW.getTime() + 2 * DAY));
      const nextWeek = await weekly.generateWeeklyCampaign(new Date(NOW.getTime() + 7 * DAY));

      expect(monday?.campaign).toMatchObject({
        reason: "overdue_payment",
        source: "automatic",
        periodKey: "overdue_payment:2026-W52",
        messageTemplate: AUTOMATIC_CAMPAIGN_DEFAULTS.overdue_payment.messageTemplate,
      });
      expect(recipientsOf(repository, "overdue_payment:2026-W52")).toEqual([overdue._id, longOverdue._id]);
      expect(rerun?.added).toBe(0);
      expect(nextWeek?.campaign?.periodKey).toBe("overdue_payment:2026-W53");
      expect(nextWeek?.added).toBe(2);
    });

    it("excludes clients without a plan, which the manual overdue filter keeps", async () => {
      const debtor = client({ name: "Debe", availableDays: 0, phone: "099000320" });
      const withoutPlan = [undefined, null, ""].map((planId, i) => ({
        ...client({ availableDays: 0, phone: `09900033${i}` }),
        planId,
      }));
      const { service, repository, clientModel } = setup([debtor, ...withoutPlan]);
      const weekly = new OverduePaymentCampaignService(clientModel as never, service);

      await weekly.generateWeeklyCampaign(NOW);
      const manual = await service.create(
        {
          title: "Atrasados",
          reason: "overdue_payment",
          messageTemplate: "Hola {nombre}",
          filters: { overdue: true },
        } as any,
        { id: "admin-1", name: "Staff" },
      );

      expect(manual.campaign.counts.total).toBe(4);
      expect(recipientsOf(repository, "overdue_payment:2026-W52")).toEqual([debtor._id]);
    });

    it("creates no campaign in a week without overdue clients", async () => {
      const { service, repository, clientModel } = setup([client({ availableDays: 3 })]);
      const weekly = new OverduePaymentCampaignService(clientModel as never, service);

      const result = await weekly.generateWeeklyCampaign(NOW);

      expect(repository.campaigns).toEqual([]);
      expect(result).toEqual({ campaign: null, added: 0, skipped: [] });
    });

    it("flags hasPaid in the detail once the client pays", async () => {
      const overdue = client({ availableDays: 0, phone: "099000310" });
      const { service, clientModel } = setup([overdue]);
      const weekly = new OverduePaymentCampaignService(clientModel as never, service);
      const result = await weekly.generateWeeklyCampaign(NOW);

      clientModel.clients[0].availableDays = 30;
      const detail = await service.detail(result!.campaign!.id);

      expect(detail.recipients[0].flags.hasPaid).toBe(true);
    });
  });
});
