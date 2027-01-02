import { MiddlewareConsumer, Module, NestModule, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { getModelToken } from "@nestjs/mongoose";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import jwt from "jsonwebtoken";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { AppModule } from "../../../../src/app/app.module";
import { NotificationCampaignsController } from "../../../../src/context/notification-campaigns/notification-campaigns.controller";
import { NotificationCampaignsService } from "../../../../src/context/notification-campaigns/notification-campaigns.service";
import { CAMPAIGN_REPOSITORY } from "../../../../src/context/notification-campaigns/repositories/campaigns.repository";
import { ResponseInterceptor } from "../../../../src/context/shared/interceptors/response-success.interceptor";
import { client, FakeClientModel, InMemoryCampaignsRepository } from "./in-memory-campaigns";

const SECRET = "test-access-secret";
const MISSING = "64c0000000000000000000ff";

type Role = "Admin" | "Trainer" | "User";
type Method = "GET" | "POST";

const ids: Record<Role, string> = {
  Admin: "64b0000000000000000000f1",
  Trainer: "64b0000000000000000000f2",
  User: "64b0000000000000000000f3",
};

/** Real middleware, guards, pipe, interceptor, controller and service; only storage is in memory. */
describe("Notification campaigns by role", () => {
  let app: NestFastifyApplication;
  let repository: InMemoryCampaignsRepository;

  const ana = client({ name: "Ana", phone: "099111111", availableDays: 0 });
  const beto = client({ name: "Beto", phone: "099222222", availableDays: 9 });
  const caro = client({ name: "Caro", phone: "099333333" });

  beforeEach(async () => {
    repository = new InMemoryCampaignsRepository();

    @Module({
      controllers: [NotificationCampaignsController],
      providers: [
        NotificationCampaignsService,
        { provide: CAMPAIGN_REPOSITORY, useValue: repository },
        { provide: getModelToken("Client"), useValue: new FakeClientModel([ana, beto, caro]) },
        { provide: ConfigService, useValue: { get: (key: string) => (key === "JWT_ACCESS_SECRET" ? SECRET : undefined) } },
      ],
    })
    class CampaignsTestModule implements NestModule {
      configure(consumer: MiddlewareConsumer) {
        AppModule.prototype.configure.call(this, consumer);
      }
    }

    process.env.JWT_ACCESS_SECRET = SECRET;
    const moduleRef = await Test.createTestingModule({ imports: [CampaignsTestModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    app.useGlobalInterceptors(new ResponseInterceptor());
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterEach(async () => {
    await app.close();
  });

  async function call(role: Role, method: Method, url: string, payload?: object) {
    const token = jwt.sign({ _id: ids[role], role, userInfo: { name: `${role} Staff` } }, SECRET);
    const response = await app.inject({
      method,
      url: `/notification-campaigns${url}`,
      payload,
      headers: { authorization: `Bearer ${token}` },
    });
    return { status: response.statusCode, data: response.json().data, body: response.body };
  }

  async function create(role: Role, overrides: object = {}) {
    return call(role, "POST", "", {
      title: "Clase especial",
      reason: "special_event",
      messageTemplate: "Hola {nombre}",
      clientIds: [ana._id, beto._id],
      ...overrides,
    });
  }

  const overdue = { title: "Cuotas", reason: "overdue_payment" };

  /** Creates a campaign as an Admin and returns its id and Ana's recipient id. */
  async function seed(overrides: object = {}) {
    const { data } = await create("Admin", overrides);
    const id: string = data.campaign.id;
    const recipient = repository.recipients.find((row) => row.campaignId === id && row.clientId === ana._id);
    return { id, recipient: String(recipient?._id) };
  }

  const routes = ({ id, recipient }: { id: string; recipient: string }): [Method, string, object?][] => [
    ["GET", `/${id}`],
    ["POST", `/${id}/recipients`, { clientIds: [caro._id] }],
    ["POST", `/${id}/recipients/${recipient}/mark-sent`],
    ["POST", `/${id}/recipients/${recipient}/undo-sent`],
    ["POST", `/${id}/recipients/${recipient}/remove`],
    ["POST", `/${id}/recipients/${recipient}/restore`],
    ["POST", `/${id}/close`],
    ["POST", `/${id}/reopen`],
  ];

  it.each(["Admin", "Trainer"] as const)("lets %s create, send and manage a regular campaign", async (role) => {
    const created = await create(role);
    expect(created.status).toBe(201);
    expect(created.data.campaign.createdBy).toEqual({ id: ids[role], name: `${role} Staff` });
    expect(created.data.campaign.counts.total).toBe(2);

    const id = created.data.campaign.id;
    const recipient = repository.recipients[0]._id;
    for (const [method, url, payload] of routes({ id, recipient })) {
      expect([url, (await call(role, method, url, payload)).status]).toEqual([url, 200]);
    }
    expect((await call(role, "GET", "")).data.items).toHaveLength(1);

    await call(role, "POST", `/${id}/recipients/${recipient}/mark-sent`);
    expect(repository.recipients[0]).toMatchObject({ status: "sent", sentBy: { id: ids[role] } });
  });

  it("rejects User tokens with 403 on every route and changes nothing", async () => {
    const regular = await seed();
    const payment = await seed(overdue);
    const before = structuredClone([repository.campaigns, repository.recipients]);

    expect((await call("User", "GET", "")).status).toBe(403);
    expect((await create("User")).status).toBe(403);
    for (const [method, url, payload] of [...routes(regular), ...routes(payment)]) {
      expect([url, (await call("User", method, url, payload)).status]).toEqual([url, 403]);
    }
    expect([repository.campaigns, repository.recipients]).toEqual(before);
  });

  describe("payment campaigns", () => {
    const paymentCampaigns: [string, object][] = [
      ["reason overdue_payment", overdue],
      ["the overdue filter", { title: "Aviso", reason: "other", clientIds: undefined, filters: { overdue: true } }],
    ];

    it.each(paymentCampaigns)("with %s stay out of the Trainer list and in the Admin list", async (_name, overrides) => {
      const regular = await seed();
      const payment = await seed(overrides);
      const listed = async (role: Role, query = "") =>
        (await call(role, "GET", query)).data.items.map((item: any) => item.id).sort();

      expect(await listed("Trainer")).toEqual([regular.id]);
      expect(await listed("Admin")).toEqual([regular.id, payment.id].sort());
      expect(await listed("Trainer", "?reason=overdue_payment")).toEqual([]);
    });

    it.each(paymentCampaigns)("with %s look missing (404) to a Trainer on every route by id", async (_name, overrides) => {
      const payment = await seed(overrides);
      const before = structuredClone([repository.campaigns, repository.recipients]);

      for (const [method, url, payload] of routes(payment)) {
        const response = await call("Trainer", method, url, payload);
        const missing = await call("Trainer", method, url.replace(payment.id, MISSING), payload);
        expect([url, response.status]).toEqual([url, 404]);
        expect(response.body.replaceAll(payment.id, MISSING)).toBe(missing.body);
      }
      expect([repository.campaigns, repository.recipients]).toEqual(before);

      for (const [method, url, payload] of routes(payment)) {
        expect([url, (await call("Admin", method, url, payload)).status]).toEqual([url, 200]);
      }
    });

    it.each(paymentCampaigns)("with %s cannot be created by a Trainer (403)", async (_name, overrides) => {
      expect((await create("Trainer", overrides)).status).toBe(403);
      expect(repository.campaigns).toHaveLength(0);
      expect((await create("Admin", overrides)).status).toBe(201);
    });
  });

  it("omits hasPaid and the overdue filter for a Trainer and keeps them for an Admin", async () => {
    const { id } = await seed({ clientIds: undefined, filters: { disabled: false, overdue: false } });

    const trainer = (await call("Trainer", "GET", `/${id}`)).data;
    expect(trainer.campaign.filters).toEqual({ disabled: false });
    expect(trainer.recipients).toHaveLength(3);
    for (const recipient of trainer.recipients) {
      expect(recipient.flags).toEqual({ disabled: false, lastContact: null });
    }
    expect((await call("Trainer", "GET", "")).data.items[0].filters).toEqual({ disabled: false });
    expect((await call("Trainer", "POST", `/${id}/close`)).data.filters).toEqual({ disabled: false });

    const admin = (await call("Admin", "GET", `/${id}`)).data;
    expect(admin.campaign.filters).toEqual({ disabled: false, overdue: false });
    expect(admin.recipients[0].flags).toEqual({ hasPaid: false, disabled: false, lastContact: null });
  });

  it("never tells a Trainer that the last contact was a payment reminder", async () => {
    const event = await seed({ title: "Evento" });
    await call("Admin", "POST", `/${event.id}/recipients/${event.recipient}/mark-sent`);
    for (const [index, title] of ["Cuota 1", "Cuota 2"].entries()) {
      const payment = await seed({ ...overdue, title });
      await call("Admin", "POST", `/${payment.id}/recipients/${payment.recipient}/mark-sent`);
      const row = repository.recipients.find((recipient) => recipient._id === payment.recipient);
      if (row) row.sentAt = new Date(Date.now() + (index + 1) * 1000);
    }
    const { id } = await seed({ title: "Otra" });
    const lastContact = async (role: Role) =>
      (await call(role, "GET", `/${id}`)).data.recipients.find((row: any) => row.clientId === ana._id).flags.lastContact;

    expect((await lastContact("Admin")).campaignTitle).toBe("Cuota 2");
    expect((await lastContact("Trainer")).campaignTitle).toBe("Evento");
  });
});
