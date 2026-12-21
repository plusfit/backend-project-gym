import { ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { NotificationCampaignsController } from "../../../../src/context/notification-campaigns/notification-campaigns.controller";
import { NotificationCampaignsService } from "../../../../src/context/notification-campaigns/notification-campaigns.service";

const SECRET = "test-access-secret";
const CAMPAIGN = "64c000000000000000000001";
const RECIPIENT = "64d000000000000000000001";
const CLIENT = "64b000000000000000000001";

const tokenFor = (role: string) =>
  jwt.sign({ _id: "64b0000000000000000000f1", role, userInfo: { name: "Ana Staff" } }, SECRET);

const ENDPOINTS: { method: "GET" | "POST"; url: string; payload?: object; admin: number }[] = [
  {
    method: "POST",
    url: "/notification-campaigns",
    payload: { title: "Evento", reason: "special_event", messageTemplate: "Hola {nombre}", clientIds: [CLIENT] },
    admin: 201,
  },
  { method: "GET", url: "/notification-campaigns", admin: 200 },
  { method: "GET", url: `/notification-campaigns/${CAMPAIGN}`, admin: 200 },
  { method: "POST", url: `/notification-campaigns/${CAMPAIGN}/recipients`, payload: { clientIds: [CLIENT] }, admin: 200 },
  { method: "POST", url: `/notification-campaigns/${CAMPAIGN}/recipients/${RECIPIENT}/remove`, admin: 200 },
  { method: "POST", url: `/notification-campaigns/${CAMPAIGN}/recipients/${RECIPIENT}/restore`, admin: 200 },
  { method: "POST", url: `/notification-campaigns/${CAMPAIGN}/recipients/${RECIPIENT}/mark-sent`, admin: 200 },
  { method: "POST", url: `/notification-campaigns/${CAMPAIGN}/recipients/${RECIPIENT}/undo-sent`, admin: 200 },
  { method: "POST", url: `/notification-campaigns/${CAMPAIGN}/close`, admin: 200 },
  { method: "POST", url: `/notification-campaigns/${CAMPAIGN}/reopen`, admin: 200 },
];

describe("Notification campaigns authorization", () => {
  let app: NestFastifyApplication;
  const service = {
    create: vi.fn(async () => ({ campaign: {}, skipped: [] })),
    list: vi.fn(async () => ({ items: [] })),
    detail: vi.fn(async () => ({ campaign: {}, recipients: [] })),
    addRecipients: vi.fn(async () => ({ campaign: {}, recipients: [], skipped: [] })),
    removeRecipient: vi.fn(async () => ({})),
    restoreRecipient: vi.fn(async () => ({})),
    markSent: vi.fn(async () => ({})),
    undoSent: vi.fn(async () => ({})),
    close: vi.fn(async () => ({})),
    reopen: vi.fn(async () => ({})),
  };

  beforeAll(async () => {
    process.env.JWT_ACCESS_SECRET = SECRET;
    const moduleRef = await Test.createTestingModule({
      controllers: [NotificationCampaignsController],
      providers: [
        { provide: NotificationCampaignsService, useValue: service },
        { provide: ConfigService, useValue: { get: (key: string) => (key === "JWT_ACCESS_SECRET" ? SECRET : undefined) } },
      ],
    }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter());
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  const call = (endpoint: (typeof ENDPOINTS)[number], role: string) =>
    app.inject({
      method: endpoint.method,
      url: endpoint.url,
      payload: endpoint.payload,
      headers: { authorization: `Bearer ${tokenFor(role)}` },
    });

  for (const endpoint of ENDPOINTS) {
    const name = `${endpoint.method} ${endpoint.url.replace(CAMPAIGN, ":id").replace(RECIPIENT, ":rid")}`;

    it(`${name} returns 403 for a client token and never reaches the service`, async () => {
      vi.clearAllMocks();
      for (const role of ["User", "Client"]) {
        const response = await call(endpoint, role);
        expect(response.statusCode).toBe(403);
        expect(response.json().message).toBe("El usuario no tiene el rol requerido");
      }
      expect(Object.values(service).every((fn) => fn.mock.calls.length === 0)).toBe(true);
    });

    it(`${name} still works for an admin token`, async () => {
      const response = await call(endpoint, "Admin");
      expect(response.statusCode).toBe(endpoint.admin);
    });
  }

  it("returns 401 without a token", async () => {
    const response = await app.inject({ method: "GET", url: "/notification-campaigns" });
    expect(response.statusCode).toBe(401);
  });
});
