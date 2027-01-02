import { BadRequestException, ConflictException, NotFoundException } from "@nestjs/common";
import sift from "sift";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ClientsController } from "../../../../src/context/clients/clients.controller";
import { toNotificationListFilters } from "../../../../src/context/notifications/dto/notification-list.dto";
import {
  RECENT_CONTACT_DAYS,
  UNDO_SENT_WINDOW_MINUTES,
} from "../../../../src/context/notifications/notifications.constants";
import { NotificationsController } from "../../../../src/context/notifications/notifications.controller";
import { NotificationsService } from "../../../../src/context/notifications/notifications.service";
import {
  buildNotificationListQuery,
  markSentGuard,
  undoSentGuard,
} from "../../../../src/context/notifications/repositories/notification-queries";
import {
  NotificationListFilters,
  SentContact,
} from "../../../../src/context/notifications/repositories/notifications.repository";
import {
  NotificationActor,
  NotificationAttemptAction,
  NotificationChannel,
  NotificationReason,
  NotificationStatus,
} from "../../../../src/context/notifications/schemas/notification.schema";

type StoredNotification = {
  _id: string;
  clientId: string;
  name: string;
  reason: NotificationReason;
  status: NotificationStatus;
  createdAt: Date;
  sentAt: Date | null;
  sentBy: NotificationActor | null;
  channel: NotificationChannel;
  attempts: { at: Date; by: NotificationActor; action: NotificationAttemptAction }[];
};

/**
 * In-memory repository. Its reads and guarded updates evaluate the very query
 * objects the Mongo repository sends (via sift, the matcher mongoose uses), so
 * the filters under test are the production ones.
 */
class InMemoryNotificationsRepository {
  readonly rows: StoredNotification[] = [];

  async findAll(offset: number, limit: number, filters: NotificationListFilters = {}) {
    return this.matching(filters)
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(offset, offset + limit)
      .map((row) => structuredClone(row));
  }

  async summarize(filters: NotificationListFilters = {}) {
    const rows = this.matching(filters);
    return {
      total: rows.length,
      sent: rows.filter((row) => row.status === NotificationStatus.COMPLETED).length,
      pending: rows.filter((row) => row.status === NotificationStatus.PENDING).length,
    };
  }

  async findById(id: string) {
    const row = this.rows.find((candidate) => candidate._id === id);
    return row ? structuredClone(row) : null;
  }

  async markSent(id: string, actor: NotificationActor, at: Date) {
    const row = this.rows.find((r) => r._id === id && sift(markSentGuard())(r));
    if (!row) return null;
    Object.assign(row, { status: NotificationStatus.COMPLETED, sentAt: at, sentBy: actor });
    row.attempts.push({ at, by: actor, action: NotificationAttemptAction.SENT });
    return structuredClone(row);
  }

  async undoSent(id: string, actor: NotificationActor, at: Date, sentAfter: Date) {
    const row = this.rows.find((r) => r._id === id && sift(undoSentGuard(sentAfter))(r));
    if (!row) return null;
    Object.assign(row, { status: NotificationStatus.PENDING, sentAt: null, sentBy: null });
    row.attempts.push({ at, by: actor, action: NotificationAttemptAction.UNDONE });
    return structuredClone(row);
  }

  async findLatestSentContacts(clientIds: string[], perClient: number): Promise<SentContact[]> {
    return clientIds.flatMap((clientId) =>
      this.rows
        .filter((row) => row.clientId === clientId && row.sentAt !== null)
        .sort((a, b) => (b.sentAt as Date).getTime() - (a.sentAt as Date).getTime())
        .slice(0, perClient)
        .map((row) => ({
          notificationId: row._id,
          clientId: row.clientId,
          sentAt: row.sentAt as Date,
          reason: row.reason,
          sentByName: row.sentBy?.name ?? null,
        })),
    );
  }

  private matching(filters: NotificationListFilters) {
    return this.rows.filter(sift(buildNotificationListQuery(filters)));
  }
}

const NOW = new Date("2026-12-13T15:00:00.000Z");
const CLIENT_A = "64b000000000000000000a01";
const CLIENT_B = "64b000000000000000000b01";
const ANA: NotificationActor = { id: "64b0000000000000000000f1", name: "Ana Staff" };
const BETO: NotificationActor = { id: "64b0000000000000000000f2", name: "Beto Staff" };

let sequence = 0;
function nextId() {
  sequence += 1;
  return `64c${String(sequence).padStart(21, "0")}`;
}

function minutesAgo(minutes: number) {
  return new Date(NOW.getTime() - minutes * 60_000);
}

function daysAgo(days: number) {
  return minutesAgo(days * 24 * 60);
}

function notification(overrides: Partial<StoredNotification> = {}): StoredNotification {
  return {
    _id: nextId(),
    clientId: CLIENT_A,
    name: "Client A",
    reason: NotificationReason.INACTIVITY,
    status: NotificationStatus.PENDING,
    createdAt: daysAgo(1),
    sentAt: null,
    sentBy: null,
    channel: NotificationChannel.WHATSAPP_MANUAL,
    attempts: [],
    ...overrides,
  };
}

function sent(at: Date, by: NotificationActor, overrides: Partial<StoredNotification> = {}) {
  return notification({
    status: NotificationStatus.COMPLETED,
    sentAt: at,
    sentBy: by,
    attempts: [{ at, by, action: NotificationAttemptAction.SENT }],
    ...overrides,
  });
}

function setup(...rows: StoredNotification[]) {
  const repository = new InMemoryNotificationsRepository();
  repository.rows.push(...rows);
  const service = new NotificationsService(
    repository as never,
    { get: () => undefined } as never,
    {} as never,
    { findLatestContacts: async () => [] } as never,
  );
  return { repository, service };
}

function list(service: NotificationsService, query: Record<string, string> = {}) {
  return service.findAll(1, 50, toNotificationListFilters(query));
}

describe("Notification manual tracking", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("exports a 7 day recent contact window", () => {
    expect(RECENT_CONTACT_DAYS).toBe(7);
  });

  describe("mark-sent", () => {
    it("completes the notification and records who sent it and when", async () => {
      const pending = notification();
      const { service, repository } = setup(pending);

      const result: any = await service.markSent(pending._id, ANA);

      expect(result.status).toBe(NotificationStatus.COMPLETED);
      expect(result.sentAt).toEqual(NOW);
      expect(result.sentBy).toEqual(ANA);
      expect(result.attempts).toEqual([{ at: NOW, by: ANA, action: "sent" }]);
      expect(repository.rows[0]).toMatchObject({ status: "COMPLETED", sentAt: NOW, sentBy: ANA });
    });

    it("returns an already sent notification unchanged", async () => {
      const pending = notification();
      const { service, repository } = setup(pending);
      await service.markSent(pending._id, ANA);
      const afterFirst = structuredClone(repository.rows[0]);

      vi.setSystemTime(new Date(NOW.getTime() + 60_000));
      const result: any = await service.markSent(pending._id, BETO);

      expect(result).toEqual(afterFirst);
      expect(repository.rows[0]).toEqual(afterFirst);
      expect(repository.rows[0].attempts).toHaveLength(1);
    });

    it("leaves a legacy completed record without sentAt as it is", async () => {
      const legacy = notification({ status: NotificationStatus.COMPLETED });
      const { service, repository } = setup(legacy);

      const result: any = await service.markSent(legacy._id, ANA);

      expect(result.sentAt).toBeNull();
      expect(repository.rows[0]).toEqual(legacy);
    });

    it("answers 404 for an unknown notification and 400 for a malformed id", async () => {
      const { service } = setup();

      await expect(service.markSent(nextId(), ANA)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.markSent("not-an-id", ANA)).rejects.toBeInstanceOf(BadRequestException);
    });

    it("takes the staff user from the access token", async () => {
      const pending = notification();
      const { service } = setup(pending);
      const controller = new NotificationsController(service, {} as never);

      const result: any = await controller.markSent(pending._id, {
        _id: ANA.id,
        email: "ana@plusfit.uy",
        userInfo: { name: "Ana Staff" },
      });

      expect(result.sentBy).toEqual(ANA);
    });
  });

  describe("undo-sent", () => {
    it("reverts a send made inside the window", async () => {
      const pending = notification();
      const { service, repository } = setup(pending);
      await service.markSent(pending._id, ANA);

      vi.setSystemTime(minutesAgo(-(UNDO_SENT_WINDOW_MINUTES - 1)));
      const result: any = await service.undoSent(pending._id, ANA);

      expect(result.status).toBe(NotificationStatus.PENDING);
      expect(result.sentAt).toBeNull();
      expect(result.sentBy).toBeNull();
      expect(result.attempts.map((attempt: any) => attempt.action)).toEqual(["sent", "undone"]);
      expect(repository.rows[0]).toMatchObject({ status: "PENDING", sentAt: null, sentBy: null });
    });

    it("answers 409 'Undo window expired' after 10 minutes and changes nothing", async () => {
      const old = sent(minutesAgo(UNDO_SENT_WINDOW_MINUTES + 1), ANA);
      const { service, repository } = setup(old);
      const before = structuredClone(old);

      const error = await service.undoSent(old._id, ANA).catch((caught) => caught);

      expect(error).toBeInstanceOf(ConflictException);
      expect(error.getStatus()).toBe(409);
      expect(error.message).toBe("Undo window expired");
      expect(repository.rows[0]).toEqual(before);
    });

    it("answers 409 for a legacy completed record without sentAt", async () => {
      const legacy = notification({ status: NotificationStatus.COMPLETED });
      const { service } = setup(legacy);

      await expect(service.undoSent(legacy._id, ANA)).rejects.toBeInstanceOf(ConflictException);
    });

    it("returns a notification that is not sent unchanged", async () => {
      const pending = notification();
      const { service, repository } = setup(pending);

      const result: any = await service.undoSent(pending._id, ANA);

      expect(result).toEqual(pending);
      expect(repository.rows[0].attempts).toHaveLength(0);
    });
  });

  describe("list filters", () => {
    function fixture() {
      const rows = {
        pendingInactivity: notification({ createdAt: daysAgo(2) }),
        pendingBirthday: notification({ reason: NotificationReason.BIRTHDAY, createdAt: daysAgo(20) }),
        sentByAnaRecently: sent(daysAgo(1), ANA, { createdAt: daysAgo(30) }),
        sentByBetoLongAgo: sent(daysAgo(15), BETO, { reason: NotificationReason.FIRST_TIME }),
        legacyCompleted: notification({ status: NotificationStatus.COMPLETED, createdAt: daysAgo(3) }),
      };
      return { rows, ...setup(...Object.values(rows)) };
    }

    const ids = (response: { data: any[] }) => response.data.map((item) => item._id).sort();

    it("filters by status, keeping ALL as no filter", async () => {
      const { service, rows } = fixture();

      expect(ids(await list(service, { status: "PENDING" }))).toEqual(
        [rows.pendingInactivity._id, rows.pendingBirthday._id].sort(),
      );
      expect((await list(service, { status: "ALL" })).data).toHaveLength(5);
    });

    it("filters by reason", async () => {
      const { service, rows } = fixture();

      expect(ids(await list(service, { reason: "Cumpleaños" }))).toEqual([rows.pendingBirthday._id]);
    });

    it("filters by the staff user who sent it", async () => {
      const { service, rows } = fixture();

      expect(ids(await list(service, { sentBy: BETO.id }))).toEqual([rows.sentByBetoLongAgo._id]);
    });

    it("dates sent notifications by sentAt and pending ones by createdAt", async () => {
      const { service, rows } = fixture();

      const lastWeek = await list(service, { from: daysAgo(7).toISOString(), to: NOW.toISOString() });

      // sentByAnaRecently was created 30 days ago but sent yesterday; the
      // legacy record has no sentAt, so a date range leaves it out.
      expect(ids(lastWeek)).toEqual([rows.pendingInactivity._id, rows.sentByAnaRecently._id].sort());
    });

    it("treats a bare 'to' day as the whole day", async () => {
      const { service, rows } = fixture();

      const result = await list(service, {
        from: "2026-12-12",
        to: "2026-12-12",
      });

      expect(ids(result)).toEqual([rows.sentByAnaRecently._id]);
    });

    it("rejects invalid filter values with 400", () => {
      expect(() => toNotificationListFilters({ status: "SENT" })).toThrow(BadRequestException);
      expect(() => toNotificationListFilters({ reason: "Otro" })).toThrow(BadRequestException);
      expect(() => toNotificationListFilters({ from: "ayer" })).toThrow(BadRequestException);
      expect(() =>
        toNotificationListFilters({ from: "2026-12-10", to: "2026-12-01" }),
      ).toThrow(BadRequestException);
    });

    it("keeps searching by name", async () => {
      const { service, repository } = fixture();
      repository.rows.push(notification({ name: "Maria Lopez" }));

      expect((await list(service, { searchQ: "maria" })).data).toHaveLength(1);
    });
  });

  describe("summary", () => {
    it("counts total, sent and pending for the applied filters", async () => {
      const { service } = setup(
        notification(),
        notification({ reason: NotificationReason.BIRTHDAY }),
        sent(daysAgo(1), ANA),
        sent(daysAgo(2), BETO, { reason: NotificationReason.BIRTHDAY }),
        notification({ status: NotificationStatus.COMPLETED }),
      );

      const all = await list(service);
      const birthdays = await list(service, { reason: "Cumpleaños" });

      expect(all.summary).toEqual({ total: 5, sent: 3, pending: 2 });
      expect(all.total).toBe(5);
      expect(birthdays.summary).toEqual({ total: 2, sent: 1, pending: 1 });
    });

    it("counts beyond the current page", async () => {
      const { service } = setup(notification(), notification(), notification());

      const page = await service.findAll(1, 1, {});

      expect(page.data).toHaveLength(1);
      expect(page.summary).toEqual({ total: 3, sent: 0, pending: 3 });
    });
  });

  describe("clientLastContact", () => {
    it("is the most recent OTHER sent notification of the same client", async () => {
      const older = sent(daysAgo(10), BETO, { reason: NotificationReason.FIRST_TIME });
      const newest = sent(daysAgo(2), ANA, { reason: NotificationReason.INACTIVITY });
      const pending = notification();
      const otherClient = sent(daysAgo(1), BETO, { clientId: CLIENT_B });
      const { service } = setup(older, newest, pending, otherClient);

      const { data } = await list(service);
      const byId = new Map(data.map((item: any) => [item._id, item.clientLastContact]));

      expect(byId.get(pending._id)).toEqual({
        sentAt: newest.sentAt,
        reason: NotificationReason.INACTIVITY,
        sentByName: "Ana Staff",
      });
      // The newest one must not point at itself.
      expect(byId.get(newest._id)).toEqual({
        sentAt: older.sentAt,
        reason: NotificationReason.FIRST_TIME,
        sentByName: "Beto Staff",
      });
      expect(byId.get(otherClient._id)).toBeNull();
    });

    it("is null when the client was never sent anything", async () => {
      const { service } = setup(notification(), notification({ status: NotificationStatus.COMPLETED }));

      const { data } = await list(service);

      expect(data.map((item: any) => item.clientLastContact)).toEqual([null, null]);
    });
  });

  describe("GET /clients/:id/last-contact", () => {
    it("returns the latest sent notification of the client", async () => {
      const { service } = setup(
        sent(daysAgo(10), BETO),
        sent(daysAgo(3), ANA, { reason: NotificationReason.BIRTHDAY }),
        notification(),
      );
      const controller = new ClientsController({} as never, service);

      await expect(controller.getLastContact(CLIENT_A, { role: "Admin" })).resolves.toEqual({
        sentAt: daysAgo(3),
        reason: NotificationReason.BIRTHDAY,
        sentByName: "Ana Staff",
      });
    });

    it("returns null when the client has no sent notification", async () => {
      const { service } = setup(notification(), notification({ status: NotificationStatus.COMPLETED }));
      const controller = new ClientsController({} as never, service);

      await expect(controller.getLastContact(CLIENT_A, { role: "Admin" })).resolves.toBeNull();
    });

    it("answers 400 for a malformed client id", async () => {
      const { service } = setup();
      const controller = new ClientsController({} as never, service);

      await expect(controller.getLastContact("nope", { role: "Admin" })).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
