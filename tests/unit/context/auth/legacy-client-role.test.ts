import { MiddlewareConsumer, Module, NestModule, ValidationPipe } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { FastifyAdapter, NestFastifyApplication } from "@nestjs/platform-fastify";
import { Test } from "@nestjs/testing";
import jwt from "jsonwebtoken";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { AppModule } from "../../../../src/app/app.module";
import { AuthService } from "../../../../src/context/auth/auth.service";
import { ClientsController } from "../../../../src/context/clients/clients.controller";
import { ClientsService } from "../../../../src/context/clients/clients.service";
import { DailyDecrementService } from "../../../../src/context/clients/services/daily-decrement.service";
import { NotificationCampaignsController } from "../../../../src/context/notification-campaigns/notification-campaigns.controller";
import { NotificationCampaignsService } from "../../../../src/context/notification-campaigns/notification-campaigns.service";
import { NotificationsService } from "../../../../src/context/notifications/notifications.service";
import { SchedulesController } from "../../../../src/context/schedules/schedules.controller";
import { SchedulesService } from "../../../../src/context/schedules/schedules.service";

const SECRETS: Record<string, string> = {
  JWT_ACCESS_SECRET: "test-access-secret",
  JWT_ACCESS_EXPIRES_IN: "1h",
  JWT_REFRESH_SECRET: "test-refresh-secret",
  JWT_REFRESH_EXPIRES_IN: "7d",
};
const config = { get: (key: string) => SECRETS[key] };
const SELF = "64b0000000000000000000a1";
const OTHER = "64b0000000000000000000a2";

/** Accounts staff created until 2025-12-30 are stored with role "Client". */
describe("Legacy Client role", () => {
  let app: NestFastifyApplication;
  const clientsService = {
    findOne: vi.fn(async (id: string) => ({ _id: id, role: "Client" })),
    findAll: vi.fn(async () => ({})),
    update: vi.fn(async (id: string) => ({ _id: id })),
  };
  const schedulesService = {
    getUserScheduleDays: vi.fn(async () => []),
    deleteClientFromSchedule: vi.fn(async () => ({})),
  };
  const campaignsService = { list: vi.fn(async () => ({ items: [] })) };

  beforeAll(async () => {
    @Module({
      controllers: [ClientsController, SchedulesController, NotificationCampaignsController],
      providers: [
        { provide: ClientsService, useValue: clientsService },
        { provide: SchedulesService, useValue: schedulesService },
        { provide: NotificationsService, useValue: {} },
        { provide: NotificationCampaignsService, useValue: campaignsService },
        { provide: ConfigService, useValue: config },
      ],
    })
    class LegacyRoleTestModule implements NestModule {
      configure(consumer: MiddlewareConsumer) {
        AppModule.prototype.configure.call(this, consumer);
      }
    }
    const moduleRef = await Test.createTestingModule({ imports: [LegacyRoleTestModule] }).compile();
    app = moduleRef.createNestApplication<NestFastifyApplication>(new FastifyAdapter(), { logger: false });
    app.useGlobalPipes(new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true }));
    await app.init();
    await app.getHttpAdapter().getInstance().ready();
  });

  afterAll(async () => {
    await app.close();
  });

  async function status(role: string | undefined, method: "GET" | "PATCH" | "DELETE", url: string, payload?: object) {
    const token = jwt.sign({ _id: SELF, role }, SECRETS.JWT_ACCESS_SECRET);
    const response = await app.inject({ method, url, payload, headers: { authorization: `Bearer ${token}` } });
    return response.statusCode;
  }

  it("lets a legacy token use its own account like a User", async () => {
    for (const role of ["Client", "User"]) {
      expect(await status(role, "GET", `/clients/${SELF}`)).toBe(200);
      expect(await status(role, "PATCH", `/clients/${SELF}`, { isOnboardingCompleted: true })).toBe(200);
      expect(await status(role, "GET", `/schedules/user/${SELF}`)).toBe(200);
      expect(await status(role, "DELETE", `/schedules/deleteClient/${OTHER}/${SELF}`)).toBe(200);
      // The User cancellation rules apply, not the staff ones.
      expect(schedulesService.deleteClientFromSchedule).toHaveBeenLastCalledWith(OTHER, SELF, true);
    }
  });

  it("never gives a legacy token staff access or another account", async () => {
    expect(await status("Client", "GET", `/clients/${OTHER}`)).toBe(403);
    expect(await status("Client", "GET", "/clients")).toBe(403);
    expect(await status("Client", "GET", "/notification-campaigns")).toBe(403);
    expect(await status("Client", "GET", `/clients/${SELF}/password`)).toBe(403);
    expect(await status("Client", "GET", `/clients/${SELF}/last-contact`)).toBe(403);
    expect(await status("Client", "PATCH", `/clients/${SELF}`, { role: "Admin" })).toBe(403);
    expect(await status("Client", "PATCH", `/clients/${SELF}`, { availablePoints: 99 })).toBe(403);
  });

  it.each(["client", "CLIENT", " Client", "Clients", "Guest", "", undefined])(
    "keeps any other role blocked: %j",
    async (role) => {
      expect(await status(role, "GET", `/clients/${SELF}`)).toBe(403);
    },
  );

  it("treats User as the unchanged role when a Trainer saves a legacy account", async () => {
    expect(await status("Trainer", "PATCH", `/clients/${OTHER}`, { role: "User" })).toBe(200);
    expect(await status("Trainer", "PATCH", `/clients/${OTHER}`, { role: "Trainer" })).toBe(403);
  });

  describe("tokens", () => {
    const roleOf = (token: string) => (jwt.decode(token) as jwt.JwtPayload).role;

    function authService(authRepository: object) {
      return new AuthService(authRepository as never, {} as never, config as never, {} as never, {} as never);
    }

    it.each([
      ["Client", "User"],
      ["User", "User"],
      ["Trainer", "Trainer"],
      ["Admin", "Admin"],
      ["Guest", "Guest"],
    ])("signs a stored %s as %s", (stored, signed) => {
      const tokens = authService({}).createToken({ _id: SELF, role: stored });
      expect([roleOf(tokens.accessToken), roleOf(tokens.refreshToken)]).toEqual([signed, signed]);
    });

    it("renews a legacy session with role User and no data migration", async () => {
      const refreshToken = jwt.sign({ _id: SELF, role: "Client", email: "a@b.uy" }, SECRETS.JWT_REFRESH_SECRET);
      const service = authService({
        getRefreshSession: async () => ({ refreshToken, role: "Client" }),
        saveRefreshToken: async () => undefined,
      });

      const renewed = (await service.refreshToken({ refreshToken })) as { accessToken: string; refreshToken: string };

      expect([roleOf(renewed.accessToken), roleOf(renewed.refreshToken)]).toEqual(["User", "User"]);
      expect(jwt.decode(renewed.accessToken)).toMatchObject({ _id: SELF, email: "a@b.uy" });
    });
  });

  it("still decrements the days of a stored legacy account", async () => {
    const find = vi.fn(async () => []);
    await new DailyDecrementService({ find } as never, {} as never).decrementAvailableDays();

    // Same query as before the Trainer exclusion: every non-staff role is included.
    expect(find).toHaveBeenCalledWith({ disabled: { $ne: true }, role: { $nin: ["Admin", "Trainer"] } });
  });
});
