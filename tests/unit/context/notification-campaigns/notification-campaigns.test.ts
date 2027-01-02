import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  RECENT_CONTACT_DAYS,
  UNDO_SENT_WINDOW_MINUTES,
} from "../../../../src/context/notification-campaigns/notification-campaigns.constants";
import { NotificationCampaignsController } from "../../../../src/context/notification-campaigns/notification-campaigns.controller";
import { NotificationCampaignsService } from "../../../../src/context/notification-campaigns/notification-campaigns.service";
import { client, setup } from "./in-memory-campaigns";

const NOW = new Date("2026-12-21T15:00:00.000Z");
const ANA = { id: "64b0000000000000000000f1", name: "Ana Staff" };
const BETO = { id: "64b0000000000000000000f2", name: "Beto Staff" };
const MISSING = "64b0000000000000000000ff";

function at(minutesFromNow: number) {
  vi.setSystemTime(new Date(NOW.getTime() + minutesFromNow * 60_000));
}

async function manual(service: NotificationCampaignsService, clientIds: string[], overrides: any = {}) {
  return service.create(
    { title: "Clase especial", reason: "special_event" as any, messageTemplate: "Hola {nombre}!", clientIds, ...overrides },
    ANA,
  );
}

describe("Notification campaigns", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("exports a 7 day recent contact window and a 10 minute undo window", () => {
    expect(RECENT_CONTACT_DAYS).toBe(7);
    expect(UNDO_SENT_WINDOW_MINUTES).toBe(10);
  });

  describe("create", () => {
    it("snapshots exactly the given clientIds and reports the unreachable ones like bulk-send", async () => {
      const ana = client({ name: "Ana", phone: "099 111 222" });
      const beto = client({ name: "Beto", phone: "+598 99 111 222" });
      const caro = client({ name: "Caro", phone: null });
      const dani = client({ name: "Dani", phone: "123" });
      const { service, repository } = setup([ana, beto, caro, dani]);

      const { campaign, skipped } = await manual(service, [ana._id, beto._id, caro._id, dani._id, MISSING]);

      expect(campaign).toMatchObject({
        title: "Clase especial",
        reason: "special_event",
        messageTemplate: "Hola {nombre}!",
        source: "manual",
        filters: null,
        periodKey: null,
        status: "open",
        createdBy: ANA,
        createdAt: NOW,
        counts: { total: 1, sent: 0, pending: 1, removed: 0 },
      });
      expect(campaign.id).toEqual(expect.any(String));
      expect(skipped).toEqual([
        { clientId: beto._id, name: "Beto", reason: "duplicate_phone" },
        { clientId: caro._id, name: "Caro", reason: "no_phone" },
        { clientId: dani._id, name: "Dani", reason: "invalid_phone" },
        { clientId: MISSING, name: null, reason: "not_found" },
      ]);
      expect(repository.recipients).toHaveLength(1);
      expect(repository.recipients[0]).toMatchObject({
        clientId: ana._id,
        name: "Ana",
        phone: "+59899111222",
        status: "pending",
        sentAt: null,
        sentBy: null,
        attempts: [{ at: NOW, by: ANA, action: "added" }],
      });
    });

    it("selects CLIENT-role clients matching the bulk-send filters and stores the filters", async () => {
      const overdueAna = client({ name: "Ana Perez", availableDays: 0 });
      const overdueAdmin = client({ name: "Ana Admin", availableDays: 0, role: "Admin", phone: "099000001" });
      const paidAna = client({ name: "Ana Paga", availableDays: 5, phone: "099000002" });
      const overdueDisabled = client({ name: "Ana Baja", availableDays: -3, disabled: true, phone: "099000003" });
      const overdueBeto = client({ name: "Beto", availableDays: -1, phone: "099000004" });
      const { service, repository } = setup([overdueAna, overdueAdmin, paidAna, overdueDisabled, overdueBeto]);

      const { campaign, skipped } = await service.create(
        {
          title: "Pagos",
          reason: "overdue_payment" as any,
          messageTemplate: "Hola {nombre}",
          filters: { searchQ: "ana", overdue: true },
        },
        ANA,
      );

      expect(campaign.filters).toEqual({ searchQ: "ana", overdue: true });
      expect(skipped).toEqual([]);
      expect(repository.recipients.map((r) => r.clientId)).toEqual([overdueAna._id]);
    });

    it("rejects a body with both or neither filters and clientIds", async () => {
      const { service } = setup();
      await expect(manual(service, [], { filters: {} })).rejects.toThrow(BadRequestException);
      await expect(
        service.create({ title: "x", reason: "other" as any, messageTemplate: "x" }, ANA),
      ).rejects.toThrow("Send either filters or clientIds");
    });
  });

  describe("list", () => {
    it("returns newest first with counts and applies status, reason, source and date filters", async () => {
      const ana = client({ phone: "099000010" });
      const beto = client({ phone: "099000011" });
      const { service, repository } = setup([ana, beto]);

      vi.setSystemTime(new Date("2026-12-01T12:00:00.000Z"));
      const old = await manual(service, [ana._id], { title: "Vieja", reason: "other" });
      vi.setSystemTime(NOW);
      const recent = await manual(service, [ana._id, beto._id], { title: "Nueva" });
      await service.markSent(recent.campaign.id, repository.recipients[1]._id, ANA);
      await service.removeRecipient(recent.campaign.id, repository.recipients[2]._id, ANA);
      await service.close(old.campaign.id);

      const all = await service.list({});
      expect(all.items.map((c) => c.title)).toEqual(["Nueva", "Vieja"]);
      expect(all.items[0].counts).toEqual({ total: 2, sent: 1, pending: 0, removed: 1 });

      expect((await service.list({ status: "closed" })).items.map((c) => c.title)).toEqual(["Vieja"]);
      expect((await service.list({ reason: "special_event" })).items.map((c) => c.title)).toEqual(["Nueva"]);
      expect((await service.list({ source: "automatic" })).items).toEqual([]);
      expect((await service.list({ from: "2026-12-10" })).items.map((c) => c.title)).toEqual(["Nueva"]);
      expect((await service.list({ to: "2026-12-01" })).items.map((c) => c.title)).toEqual(["Vieja"]);
    });

    it("rejects unknown filter values", async () => {
      const { service } = setup();
      await expect(service.list({ status: "done" })).rejects.toThrow(BadRequestException);
      await expect(service.list({ reason: "x" })).rejects.toThrow(BadRequestException);
      await expect(service.list({ source: "x" })).rejects.toThrow(BadRequestException);
      await expect(service.list({ from: "nope" })).rejects.toThrow(BadRequestException);
    });
  });

  describe("detail", () => {
    it("interpolates the message per recipient and builds the wa.me link", async () => {
      const ana = client({ name: "Ana & Co", phone: "099123456" });
      const { service } = setup([ana]);
      const { campaign } = await manual(service, [ana._id]);

      const { recipients } = await service.detail(campaign.id);

      expect(recipients[0]).toMatchObject({
        clientId: ana._id,
        campaignId: campaign.id,
        message: "Hola Ana & Co!",
        waLink: `https://wa.me/59899123456?text=${encodeURIComponent("Hola Ana & Co!")}`,
        flags: { hasPaid: false, disabled: false, lastContact: null },
      });
    });

    it("flags hasPaid only on overdue_payment campaigns once the client is no longer overdue", async () => {
      const paid = client({ availableDays: 0, phone: "099000020" });
      const still = client({ availableDays: 0, phone: "099000021" });
      const { service, clientModel } = setup([paid, still]);
      const overdue = await manual(service, [paid._id, still._id], { reason: "overdue_payment" });
      const other = await manual(service, [paid._id]);
      clientModel.clients[0].availableDays = 30;

      const byClient = (detail: any) => Object.fromEntries(detail.recipients.map((r: any) => [r.clientId, r.flags.hasPaid]));
      expect(byClient(await service.detail(overdue.campaign.id))).toEqual({ [paid._id]: true, [still._id]: false });
      expect(byClient(await service.detail(other.campaign.id))).toEqual({ [paid._id]: false });
    });

    it("flags disabled and deleted clients", async () => {
      const disabled = client({ phone: "099000030" });
      const deleted = client({ phone: "099000031" });
      const { service, clientModel } = setup([disabled, deleted]);
      const { campaign } = await manual(service, [disabled._id, deleted._id]);
      clientModel.clients[0].disabled = true;
      clientModel.clients.pop();

      const { recipients } = await service.detail(campaign.id);
      expect(recipients.map((r) => r.flags.disabled)).toEqual([true, true]);
    });

    it("shows the most recent OTHER sent recipient of the client as lastContact", async () => {
      const ana = client({ phone: "099000040" });
      const { service, repository } = setup([ana]);
      const first = await manual(service, [ana._id], { title: "Primera" });
      const second = await manual(service, [ana._id], { title: "Segunda" });
      const third = await manual(service, [ana._id], { title: "Tercera" });
      const [r1, r2, r3] = repository.recipients;

      at(-60 * 24 * 3);
      await service.markSent(first.campaign.id, r1._id, BETO);
      at(-60);
      await service.markSent(second.campaign.id, r2._id, ANA);
      at(0);

      const lastOf = async (id: string) => (await service.detail(id)).recipients[0].flags.lastContact;
      expect(await lastOf(third.campaign.id)).toEqual({
        sentAt: new Date(NOW.getTime() - 60 * 60_000),
        campaignTitle: "Segunda",
        sentByName: "Ana Staff",
      });
      // Its own send never counts: the previous one is reported instead.
      expect(await lastOf(second.campaign.id)).toEqual({
        sentAt: new Date(NOW.getTime() - 3 * 24 * 60 * 60_000),
        campaignTitle: "Primera",
        sentByName: "Beto Staff",
      });
      expect(await lastOf(first.campaign.id)).toMatchObject({ campaignTitle: "Segunda" });
      expect(r3.status).toBe("pending");
    });

    it("returns 404 for an unknown campaign and 400 for a malformed id", async () => {
      const { service } = setup();
      await expect(service.detail(MISSING)).rejects.toThrow(NotFoundException);
      await expect(service.detail("nope")).rejects.toThrow(BadRequestException);
    });
  });

  describe("recipients", () => {
    it("adds new clients idempotently and keeps phones unique within the campaign", async () => {
      const ana = client({ phone: "099000050" });
      const beto = client({ phone: "099000051" });
      const twin = client({ name: "Gemela", phone: "099000050" });
      const { service, repository } = setup([ana, beto, twin]);
      const { campaign } = await manual(service, [ana._id]);
      await service.removeRecipient(campaign.id, repository.recipients[0]._id, ANA);

      const first = await service.addRecipients(campaign.id, [ana._id, beto._id, beto._id, twin._id], BETO);
      const again = await service.addRecipients(campaign.id, [ana._id, beto._id], BETO);

      expect(first.skipped).toEqual([{ clientId: twin._id, name: "Gemela", reason: "duplicate_phone" }]);
      expect(first.recipients.map((r) => [r.clientId, r.status])).toEqual([
        [ana._id, "removed"],
        [beto._id, "pending"],
      ]);
      expect(first.recipients[1].attempts).toEqual([{ at: NOW, by: BETO, action: "added" }]);
      expect(again.recipients).toEqual(first.recipients);
      expect(again.campaign.counts).toEqual({ total: 2, sent: 0, pending: 1, removed: 1 });
    });

    it("removes a pending recipient and restores it, recording both attempts", async () => {
      const ana = client();
      const { service, repository } = setup([ana]);
      const { campaign } = await manual(service, [ana._id]);
      const rid = repository.recipients[0]._id;

      const removed = await service.removeRecipient(campaign.id, rid, BETO);
      const removedAgain = await service.removeRecipient(campaign.id, rid, BETO);
      const restored = await service.restoreRecipient(campaign.id, rid, BETO);
      const restoredAgain = await service.restoreRecipient(campaign.id, rid, BETO);

      expect(removed.status).toBe("removed");
      expect(removedAgain).toEqual(removed);
      expect(restored.status).toBe("pending");
      expect(restoredAgain).toEqual(restored);
      expect(restored.attempts.map((a) => a.action)).toEqual(["added", "removed", "restored"]);
    });

    it("refuses to remove a sent recipient and to mark a removed one", async () => {
      const ana = client({ phone: "099000060" });
      const beto = client({ phone: "099000061" });
      const { service, repository } = setup([ana, beto]);
      const { campaign } = await manual(service, [ana._id, beto._id]);
      const [sent, removed] = repository.recipients;
      await service.markSent(campaign.id, sent._id, ANA);
      await service.removeRecipient(campaign.id, removed._id, ANA);

      await expect(service.removeRecipient(campaign.id, sent._id, ANA)).rejects.toThrow(ConflictException);
      await expect(service.markSent(campaign.id, removed._id, ANA)).rejects.toThrow(ConflictException);
      expect(repository.recipients.map((r) => r.status)).toEqual(["sent", "removed"]);
    });

    it("returns 404 for a recipient of another campaign", async () => {
      const ana = client();
      const { service, repository } = setup([ana]);
      const one = await manual(service, [ana._id]);
      const two = await manual(service, []);
      await expect(service.markSent(two.campaign.id, repository.recipients[0]._id, ANA)).rejects.toThrow(
        NotFoundException,
      );
      expect(one.campaign.counts.pending).toBe(1);
    });
  });

  describe("mark-sent and undo-sent", () => {
    async function pendingRecipient() {
      const ana = client();
      const ctx = setup([ana]);
      const { campaign } = await manual(ctx.service, [ana._id]);
      return { ...ctx, campaignId: campaign.id, rid: ctx.repository.recipients[0]._id };
    }

    it("marks sent with who and when, and is idempotent", async () => {
      const { service, repository, campaignId, rid } = await pendingRecipient();

      const sent = await service.markSent(campaignId, rid, ANA);
      at(1);
      const again = await service.markSent(campaignId, rid, BETO);

      expect(sent).toMatchObject({ status: "sent", sentAt: NOW, sentBy: ANA });
      expect(sent.attempts.slice(1)).toEqual([{ at: NOW, by: ANA, action: "sent" }]);
      expect(again).toEqual(sent);
      expect(repository.recipients[0].attempts).toHaveLength(2);
    });

    it("undoes within the window back to pending with an undone attempt", async () => {
      const { service, campaignId, rid } = await pendingRecipient();
      await service.markSent(campaignId, rid, ANA);
      at(UNDO_SENT_WINDOW_MINUTES);

      const undone = await service.undoSent(campaignId, rid, BETO);

      expect(undone).toMatchObject({ status: "pending", sentAt: null, sentBy: null });
      expect(undone.attempts.map((a) => a.action)).toEqual(["added", "sent", "undone"]);
      expect(undone.attempts[2].by).toEqual(BETO);
    });

    it("refuses to undo after the window with 409 Undo window expired", async () => {
      const { service, repository, campaignId, rid } = await pendingRecipient();
      await service.markSent(campaignId, rid, ANA);
      at(UNDO_SENT_WINDOW_MINUTES + 1);

      const error = await service.undoSent(campaignId, rid, ANA).catch((e) => e);

      expect(error).toBeInstanceOf(ConflictException);
      expect(error.message).toBe("Undo window expired");
      expect(repository.recipients[0].status).toBe("sent");
    });

    it("returns a non-sent recipient unchanged on undo", async () => {
      const { service, repository, campaignId, rid } = await pendingRecipient();
      const before = structuredClone(repository.recipients[0]);

      const result = await service.undoSent(campaignId, rid, ANA);

      expect(result.status).toBe("pending");
      expect(repository.recipients[0]).toEqual(before);
    });
  });

  describe("close and reopen", () => {
    it("switches the campaign status", async () => {
      const { service } = setup();
      const { campaign } = await manual(service, []);

      expect((await service.close(campaign.id)).status).toBe("closed");
      expect((await service.reopen(campaign.id)).status).toBe("open");
      await expect(service.close(MISSING)).rejects.toThrow(NotFoundException);
    });
  });

  describe("closed campaign", () => {
    async function closedWith() {
      const ana = client({ phone: "099000070" });
      const beto = client({ phone: "099000071" });
      const caro = client({ phone: "099000072" });
      const ctx = setup([ana, beto, caro]);
      const { campaign } = await manual(ctx.service, [ana._id, beto._id]);
      const [pending, sent] = ctx.repository.recipients;
      await ctx.service.markSent(campaign.id, sent._id, ANA);
      await ctx.service.close(campaign.id);
      const snapshot = structuredClone(ctx.repository.recipients);
      return { ...ctx, id: campaign.id, pending, sent, caro, snapshot };
    }

    async function expectClosed(action: Promise<unknown>) {
      const error: any = await action.catch((e) => e);
      expect(error).toBeInstanceOf(ConflictException);
      expect(error.message).toBe("Campaign is closed");
    }

    it("refuses mark-sent with 409", async () => {
      const { service, repository, id, pending, snapshot } = await closedWith();
      await expectClosed(service.markSent(id, pending._id, ANA));
      expect(repository.recipients).toEqual(snapshot);
    });

    it("refuses undo-sent with 409", async () => {
      const { service, repository, id, sent, snapshot } = await closedWith();
      await expectClosed(service.undoSent(id, sent._id, ANA));
      expect(repository.recipients).toEqual(snapshot);
    });

    it("refuses remove with 409", async () => {
      const { service, repository, id, pending, snapshot } = await closedWith();
      await expectClosed(service.removeRecipient(id, pending._id, ANA));
      expect(repository.recipients).toEqual(snapshot);
    });

    it("refuses restore with 409", async () => {
      const { service, repository, id, pending } = await closedWith();
      await service.reopen(id);
      await service.removeRecipient(id, pending._id, ANA);
      await service.close(id);
      const snapshot = structuredClone(repository.recipients);
      await expectClosed(service.restoreRecipient(id, pending._id, ANA));
      expect(repository.recipients).toEqual(snapshot);
    });

    it("refuses adding recipients with 409", async () => {
      const { service, repository, id, caro, snapshot } = await closedWith();
      await expectClosed(service.addRecipients(id, [caro._id], ANA));
      expect(repository.recipients).toEqual(snapshot);
    });

    it("accepts changes again once reopened", async () => {
      const { service, id, pending } = await closedWith();
      const reopened = await service.reopen(id);
      const sent = await service.markSent(id, pending._id, ANA);
      expect(reopened.status).toBe("open");
      expect(sent.status).toBe("sent");
    });
  });

  describe("controller", () => {
    it("acts as the staff user from the token", async () => {
      const ana = client();
      const { service, repository } = setup([ana]);
      const controller = new NotificationCampaignsController(service);
      const token = { _id: ANA.id, userInfo: { name: ANA.name } };

      const { campaign } = await controller.create(
        { title: "t", reason: "other" as any, messageTemplate: "m", clientIds: [ana._id] },
        token,
      );
      const sent = await controller.markSent(campaign.id, repository.recipients[0]._id, token);

      expect(campaign.createdBy).toEqual(ANA);
      expect(sent.sentBy).toEqual(ANA);
    });
  });
});
