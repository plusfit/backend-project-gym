import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { ClientsController } from "../../../../src/context/clients/clients.controller";
import { ClientsService } from "../../../../src/context/clients/clients.service";
import { NotificationsService } from "../../../../src/context/notifications/notifications.service";
import { createStaffApp, SELF } from "../staff-app";

const OTHER = "64b0000000000000000000a2";

describe("PATCH /clients/:id by role", () => {
  const clientsService = {
    findOne: vi.fn(async (id: string) => ({ _id: id, role: "User" })),
    update: vi.fn(async (id: string) => ({ _id: id })),
    updateAvatar: vi.fn(async (id: string) => ({ _id: id })),
  };
  let staff: Awaited<ReturnType<typeof createStaffApp>>;

  beforeAll(async () => {
    staff = await createStaffApp(
      [ClientsController],
      [
        { provide: ClientsService, useValue: clientsService },
        { provide: NotificationsService, useValue: {} },
      ],
    );
  });

  afterAll(async () => {
    await staff.app.close();
  });

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe.each(["User", "Client"])("as %s on their own account", (role) => {
    it.each([
      ["email", { email: "otro@mail.com" }],
      ["CI", { userInfo: { CI: "12345678" } }],
      ["CI with a dotted key", { userInfo: { "userInfo.CI": "12345678" } }],
      ["CI next to an allowed field", { isOnboardingCompleted: true, userInfo: { CI: "12345678" } }],
      ["email next to an allowed field", { isOnboardingCompleted: true, email: "otro@mail.com" }],
      ["any other profile data", { userInfo: { name: "Otro" } }],
      ["a null profile", { userInfo: null }],
      ["password", { password: "secret123" }],
      ["plainPassword", { plainPassword: "secret123" }],
      ["availablePoints", { availablePoints: 99 }],
    ])("answers 403 to %s and writes nothing", async (_name, payload) => {
      const response = await staff.call(role, "PATCH", `/clients/${SELF}`, payload);
      expect(response.statusCode).toBe(403);
      expect(clientsService.update).not.toHaveBeenCalled();
    });

    it("keeps what the client app sends working", async () => {
      const onboarding = await staff.call(role, "PATCH", `/clients/${SELF}`, { isOnboardingCompleted: true });
      expect(onboarding.statusCode).toBe(200);
      expect(clientsService.update).toHaveBeenCalledWith(SELF, { isOnboardingCompleted: true });

      const avatar = await staff.call(role, "PATCH", `/clients/${SELF}/avatar`, { avatarUrl: "https://x.uy/a.png" });
      expect(avatar.statusCode).toBe(200);
    });
  });

  it.each(["Admin", "Trainer"])("still lets %s correct a member's email and CI", async (role) => {
    const payload = { email: "nuevo@mail.com", userInfo: { CI: "12345678" } };
    expect((await staff.call(role, "PATCH", `/clients/${OTHER}`, payload)).statusCode).toBe(200);
    expect(clientsService.update).toHaveBeenCalledWith(OTHER, payload);
  });
});
