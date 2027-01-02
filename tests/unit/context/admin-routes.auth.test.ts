import { MiddlewareConsumer, Module, NestModule, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { AppModule } from "../../../src/app/app.module";
import { ClientsController } from "../../../src/context/clients/clients.controller";
import { ClientsService } from "../../../src/context/clients/clients.service";
import { NotificationCampaignsController } from "../../../src/context/notification-campaigns/notification-campaigns.controller";
import { NotificationCampaignsService } from "../../../src/context/notification-campaigns/notification-campaigns.service";
import { NotificationsController } from "../../../src/context/notifications/notifications.controller";
import { NotificationsService } from "../../../src/context/notifications/notifications.service";
import { InactivityCheckService } from "../../../src/context/notifications/services/inactivity-check.service";

const SECRET = "test-access-secret";
const CAMPAIGN = "64c000000000000000000001";
const RECIPIENT = "64d000000000000000000001";
const CLIENT = "64b000000000000000000001";
const NOTIFICATION = "64e000000000000000000001";

const tokenFor = (role: string) =>
  jwt.sign({ _id: "64b0000000000000000000f1", role, userInfo: { name: "Ana Staff" } }, SECRET);

type Endpoint = { method: "GET" | "POST" | "PATCH"; url: string; payload?: object; admin: number; trainer?: boolean };

/** Admin routes of the notification screens; `trainer` marks the ones a Trainer may also use. */
const ADMIN_ROUTES: Endpoint[] = [
  {
    method: "POST",
    trainer: true, url: "/notification-campaigns",
    payload: { title: "Evento", reason: "special_event", messageTemplate: "Hola {nombre}", clientIds: [CLIENT] },
    admin: 201,
  },
  { method: "GET", trainer: true, url: "/notification-campaigns", admin: 200 },
  { method: "GET", trainer: true, url: `/notification-campaigns/${CAMPAIGN}`, admin: 200 },
  { method: "POST", trainer: true, url: `/notification-campaigns/${CAMPAIGN}/recipients`, payload: { clientIds: [CLIENT] }, admin: 200 },
  { method: "POST", trainer: true, url: `/notification-campaigns/${CAMPAIGN}/recipients/${RECIPIENT}/remove`, admin: 200 },
  { method: "POST", trainer: true, url: `/notification-campaigns/${CAMPAIGN}/recipients/${RECIPIENT}/restore`, admin: 200 },
  { method: "POST", trainer: true, url: `/notification-campaigns/${CAMPAIGN}/recipients/${RECIPIENT}/mark-sent`, admin: 200 },
  { method: "POST", trainer: true, url: `/notification-campaigns/${CAMPAIGN}/recipients/${RECIPIENT}/undo-sent`, admin: 200 },
  { method: "POST", trainer: true, url: `/notification-campaigns/${CAMPAIGN}/close`, admin: 200 },
  { method: "POST", trainer: true, url: `/notification-campaigns/${CAMPAIGN}/reopen`, admin: 200 },
  { method: "GET", url: "/notifications?status=PENDING", admin: 200 },
  { method: "POST", url: `/notifications/${NOTIFICATION}/mark-sent`, admin: 200 },
  { method: "POST", url: `/notifications/${NOTIFICATION}/undo-sent`, admin: 200 },
  { method: "POST", url: "/notifications/check-inactivity", admin: 201 },
  { method: "GET", trainer: true, url: `/clients/${CLIENT}/last-contact`, admin: 200 },
];

const stub = (...methods: string[]) =>
  Object.fromEntries(methods.map((name) => [name, vi.fn(async () => ({}))])) as Record<string, ReturnType<typeof vi.fn>>;

const campaignsService = stub(
  "create", "list", "detail", "addRecipients", "removeRecipient", "restoreRecipient", "markSent", "undoSent", "close", "reopen",
);
const notificationsService = stub("findAll", "markSent", "undoSent", "update", "getClientLastContact");
const inactivityCheckService = stub("manualCheck");
const clientsService = stub("findOne");
const services = [campaignsService, notificationsService, inactivityCheckService, clientsService];

/**
 * The production middleware chain (AppModule.configure: AuthMiddleware with
 * its exclusions, logger, correlation id) in front of the real controllers,
 * with their services stubbed so no database is needed.
 */
@Module({
  controllers: [NotificationCampaignsController, NotificationsController, ClientsController],
  providers: [
    { provide: NotificationCampaignsService, useValue: campaignsService },
    { provide: NotificationsService, useValue: notificationsService },
    { provide: InactivityCheckService, useValue: inactivityCheckService },
    { provide: ClientsService, useValue: clientsService },
    { provide: ConfigService, useValue: { get: (key: string) => (key === "JWT_ACCESS_SECRET" ? SECRET : undefined) } },
  ],
})
class AdminRoutesTestModule implements NestModule {
  configure(consumer: MiddlewareConsumer) {
    AppModule.prototype.configure.call(this, consumer);
  }
}

describe("Staff notification routes", () => {
  let app: NestFastifyApplication;

  beforeAll(async () => {
    process.env.JWT_ACCESS_SECRET = SECRET;
    const moduleRef = await Test.createTestingModule({ imports: [AdminRoutesTestModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  const call = (endpoint: Endpoint, token?: string) =>
    app.inject({
      method: endpoint.method,
      url: endpoint.url,
      payload: endpoint.payload,
      headers: token ? { authorization: `Bearer ${token}` } : {},
    });

  const serviceCalls = () => services.flatMap((service) => Object.values(service)).reduce((n, fn) => n + fn.mock.calls.length, 0);

  for (const endpoint of ADMIN_ROUTES) {
    const name = `${endpoint.method} ${endpoint.url}`;

    it(`${name}: 401 without a token`, async () => {
      const response = await call(endpoint);
      expect(response.statusCode).toBe(401);
      // AuthMiddleware's message: the request was stopped before the guard.
      expect(response.json().message).toBe("Token inválido o expirado: Token no encontrado");
      expect(serviceCalls()).toBe(0);
    });

    it(`${name}: 403 for client tokens`, async () => {
      for (const role of ["User", "Client"]) {
        const response = await call(endpoint, tokenFor(role));
        expect(response.statusCode).toBe(403);
        expect(response.json().message).toBe("El usuario no tiene el rol requerido");
      }
      expect(serviceCalls()).toBe(0);
    });

    it(`${name}: ${endpoint.trainer ? endpoint.admin : 403} for a trainer token`, async () => {
      const response = await call(endpoint, tokenFor("Trainer"));
      expect(response.statusCode).toBe(endpoint.trainer ? endpoint.admin : 403);
      expect(serviceCalls()).toBe(endpoint.trainer ? 1 : 0);
    });

    it(`${name}: ${endpoint.admin} for an admin token`, async () => {
      const response = await call(endpoint, tokenFor("Admin"));
      expect(response.statusCode).toBe(endpoint.admin);
      expect(serviceCalls()).toBe(1);
    });
  }

  it("rejects a token signed with another secret with 401", async () => {
    const forged = jwt.sign({ _id: "x", role: "Admin" }, "another-secret");
    const response = await call(ADMIN_ROUTES[1], forged);
    expect(response.statusCode).toBe(401);
    expect(response.json().message).toBe("Token inválido o expirado: invalid signature");
    expect(serviceCalls()).toBe(0);
  });

  it("rejects client tokens on the other legacy /notifications routes with 403", async () => {
    const response = await call(
      { method: "PATCH", url: `/notifications/${NOTIFICATION}`, payload: {}, admin: 200 },
      tokenFor("User"),
    );
    expect(response.statusCode).toBe(403);
    expect(serviceCalls()).toBe(0);
  });
});
