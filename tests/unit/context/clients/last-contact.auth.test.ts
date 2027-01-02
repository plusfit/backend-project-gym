import { getModelToken } from "@nestjs/mongoose";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { ClientsController } from "../../../../src/context/clients/clients.controller";
import { ClientsService } from "../../../../src/context/clients/clients.service";
import { NotificationCampaignsService } from "../../../../src/context/notification-campaigns/notification-campaigns.service";
import { CAMPAIGN_REPOSITORY } from "../../../../src/context/notification-campaigns/repositories/campaigns.repository";
import { NotificationsController } from "../../../../src/context/notifications/notifications.controller";
import { NotificationsService } from "../../../../src/context/notifications/notifications.service";
import { NOTIFICATION_REPOSITORY } from "../../../../src/context/notifications/repositories/notifications.repository";
import { InactivityCheckService } from "../../../../src/context/notifications/services/inactivity-check.service";
import { client, FakeClientModel, InMemoryCampaignsRepository } from "../notification-campaigns/in-memory-campaigns";
import { createStaffApp } from "../staff-app";

const ACTOR = { id: "64b0000000000000000000f9", name: "Ana Staff" };

/** Real guards, controllers and services; only storage is in memory. */
describe("Last contact counts campaign sends and old notifications", () => {
  const member = client({ name: "Beto", phone: "099222222" });
  let campaigns: InMemoryCampaignsRepository;
  let campaignsService: NotificationCampaignsService;
  let oldContacts: any[];
  let oldNotifications: any[];
  let staff: Awaited<ReturnType<typeof createStaffApp>>;

  beforeEach(async () => {
    campaigns = new InMemoryCampaignsRepository();
    oldContacts = [];
    oldNotifications = [];
    staff = await createStaffApp(
      [ClientsController, NotificationsController],
      [
        NotificationsService,
        NotificationCampaignsService,
        { provide: CAMPAIGN_REPOSITORY, useValue: campaigns },
        {
          provide: NOTIFICATION_REPOSITORY,
          useValue: {
            findLatestSentContacts: async (_ids: string[], perClient: number) => oldContacts.slice(0, perClient),
            findAll: async () => oldNotifications,
            summarize: async () => ({ total: oldNotifications.length, sent: 0, pending: 0 }),
          },
        },
        { provide: getModelToken("Client"), useValue: new FakeClientModel([member]) },
        { provide: ClientsService, useValue: {} },
        { provide: InactivityCheckService, useValue: {} },
      ],
    );
    campaignsService = staff.app.get(NotificationCampaignsService);
  });

  afterEach(async () => {
    await staff.app.close();
  });

  const daysAgo = (days: number) => new Date(Date.now() - days * 86_400_000);

  async function send(days: number, overrides: object = {}) {
    const { campaign } = await campaignsService.create(
      { title: "Clase", reason: "special_event", messageTemplate: "Hola", clientIds: [member._id], ...overrides } as never,
      ACTOR,
    );
    const row = campaigns.recipients[campaigns.recipients.length - 1];
    await campaignsService.markSent(campaign.id, row._id, ACTOR);
    row.sentAt = daysAgo(days);
    return { campaignId: campaign.id, row };
  }

  function oldSend(days: number, notificationId = "old-1") {
    oldContacts.push({
      notificationId,
      clientId: member._id,
      sentAt: daysAgo(days),
      reason: "Cumpleaños",
      sentByName: "Caro Staff",
    });
  }

  async function lastContact(role: string) {
    const response = await staff.call(role, "GET", `/clients/${member._id}/last-contact`);
    expect(response.statusCode).toBe(200);
    return response.json().data;
  }

  it.each(["Admin", "Trainer"])("shows a campaign send to %s, with the reason in the same wording as before", async (role) => {
    const { row } = await send(1);
    expect(await lastContact(role)).toEqual({
      sentAt: row.sentAt?.toISOString(),
      reason: "Evento especial",
      sentByName: "Ana Staff",
    });
  });

  it("returns the most recent of both sources, whichever it is", async () => {
    oldSend(3);
    await send(5);
    expect(await lastContact("Admin")).toMatchObject({ reason: "Cumpleaños", sentByName: "Caro Staff" });

    await send(1, { reason: "inactivity" });
    expect(await lastContact("Admin")).toMatchObject({ reason: "Inactividad", sentByName: "Ana Staff" });
  });

  it("ignores an undone campaign send", async () => {
    oldSend(3);
    const { campaignId, row } = await send(0);
    await campaignsService.undoSent(campaignId, row._id, ACTOR);
    expect(await lastContact("Admin")).toMatchObject({ reason: "Cumpleaños" });
  });

  it("is null when only an undone send exists", async () => {
    const { campaignId, row } = await send(0);
    await campaignsService.undoSent(campaignId, row._id, ACTOR);
    expect(await lastContact("Admin")).toBeNull();
  });

  it.each([
    ["the overdue reason", { reason: "overdue_payment" }],
    ["the overdue filter", { clientIds: undefined, filters: { overdue: true } }],
  ])("hides sends of payment campaigns with %s from a Trainer only", async (_name, overrides) => {
    member.availableDays = 0;
    await send(4);
    await send(2, overrides);
    await send(1, overrides);

    expect((await lastContact("Admin")).sentAt).toBe(campaigns.recipients[2].sentAt?.toISOString());
    expect((await lastContact("Trainer")).sentAt).toBe(campaigns.recipients[0].sentAt?.toISOString());
  });

  it("is null for a Trainer when every send was a payment one", async () => {
    await send(1, { reason: "overdue_payment" });
    expect(await lastContact("Trainer")).toBeNull();
  });

  it("stays blocked for User and legacy Client tokens", async () => {
    for (const role of ["User", "Client"]) {
      expect((await staff.call(role, "GET", `/clients/${member._id}/last-contact`)).statusCode).toBe(403);
    }
  });

  it("also counts campaign sends in clientLastContact of GET /notifications", async () => {
    oldSend(3);
    oldNotifications = [{ _id: "old-1", clientId: member._id }, { _id: "old-2", clientId: member._id }];
    const listed = async () =>
      (await staff.call("Admin", "GET", "/notifications")).json().data.data.map((item: any) => item.clientLastContact);

    expect(await listed()).toEqual([null, expect.objectContaining({ reason: "Cumpleaños" })]);

    await send(1);
    expect(await listed()).toEqual([
      expect.objectContaining({ reason: "Evento especial" }),
      expect.objectContaining({ reason: "Evento especial" }),
    ]);
  });
});
