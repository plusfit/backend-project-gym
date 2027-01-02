import {
	type ExecutionContext,
	ForbiddenException,
	type Type,
	UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import jwt from "jsonwebtoken";
import { describe, expect, it, vi } from "vitest";

import { AuthMiddleware } from "../../../../../src/context/auth/middlewares/auth.middleware";
import { Role } from "../../../../../src/context/shared/constants/roles.constant";
import { EClientRole } from "../../../../../src/context/shared/enums/clients-role.enum";
import {
	assertSelfOrAdmin,
	assertSelfOrStaff,
	assertTrainerCanManageClient,
	getAuthenticatedUserId,
	isSameUserId,
	isStaffRole,
} from "../../../../../src/context/shared/guards/roles/ownership.utils";
import {
	Roles,
	ROLES_KEY,
} from "../../../../../src/context/shared/guards/roles/roles.decorator";
import { RolesGuard } from "../../../../../src/context/shared/guards/roles/roles.guard";

const TEST_SECRET = "test-jwt-access-secret";

function signToken(payload: Record<string, unknown>, secret = TEST_SECRET): string {
	return jwt.sign(payload, secret, { expiresIn: "1h" });
}

function createGuard(secret: string | undefined = TEST_SECRET) {
	const reflector = new Reflector();
	const configService = {
		get: vi.fn().mockImplementation((key: string) =>
			key === "JWT_ACCESS_SECRET" ? secret : undefined,
		),
	};
	return new RolesGuard(reflector, configService as never);
}

function createExecutionContext(
	handler: (...args: unknown[]) => unknown,
	controllerClass: Type<unknown>,
	request: Record<string, unknown>,
): ExecutionContext {
	return {
		getHandler: () => handler,
		getClass: () => controllerClass,
		switchToHttp: () => ({
			getRequest: () => request,
		}),
	} as unknown as ExecutionContext;
}

@Roles(Role.Admin)
class AdminClassController {
	adminInherited() {}

	@Roles(Role.Admin, Role.Trainer, Role.User)
	sharedOverride() {}
}

class MixedController {
	@Roles(Role.Admin)
	adminOnly() {}

	@Roles(Role.Admin, Role.Trainer)
	staffOnly() {}

	@Roles(Role.Admin, Role.Trainer, Role.User)
	clientAllowed() {}

	unprotected() {}
}

describe("RolesGuard", () => {
	it("allows requests when no @Roles metadata is set", () => {
		const guard = createGuard();
		const ctx = createExecutionContext(
			MixedController.prototype.unprotected,
			MixedController,
			{ headers: {} },
		);

		expect(guard.canActivate(ctx)).toBe(true);
	});

	it("allows Admin on admin-only routes and attaches req.user", () => {
		const guard = createGuard();
		const token = signToken({ _id: "admin-1", role: Role.Admin });
		const req: Record<string, unknown> = {
			headers: { authorization: `Bearer ${token}` },
		};
		const ctx = createExecutionContext(
			MixedController.prototype.adminOnly,
			MixedController,
			req,
		);

		expect(guard.canActivate(ctx)).toBe(true);
		expect(req.user).toMatchObject({ _id: "admin-1", role: Role.Admin });
	});

	it("rejects User and Trainer with 403 Forbidden on admin-only routes", () => {
		const guard = createGuard();
		const userToken = signToken({ _id: "user-1", role: Role.User });
		const trainerToken = signToken({ _id: "trainer-1", role: Role.Trainer });

		const userCtx = createExecutionContext(
			MixedController.prototype.adminOnly,
			MixedController,
			{ headers: { authorization: `Bearer ${userToken}` } },
		);
		const trainerCtx = createExecutionContext(
			MixedController.prototype.adminOnly,
			MixedController,
			{ headers: { authorization: `Bearer ${trainerToken}` } },
		);

		expect(() => guard.canActivate(userCtx)).toThrow(ForbiddenException);
		expect(() => guard.canActivate(trainerCtx)).toThrow(ForbiddenException);
	});

	it("allows Admin and Trainer on staff-only routes and rejects User with 403", () => {
		const guard = createGuard();
		const adminToken = signToken({ _id: "admin-1", role: Role.Admin });
		const trainerToken = signToken({ _id: "trainer-1", role: Role.Trainer });
		const userToken = signToken({ _id: "user-1", role: Role.User });

		const adminCtx = createExecutionContext(
			MixedController.prototype.staffOnly,
			MixedController,
			{ headers: { authorization: `Bearer ${adminToken}` } },
		);
		const trainerCtx = createExecutionContext(
			MixedController.prototype.staffOnly,
			MixedController,
			{ headers: { authorization: `Bearer ${trainerToken}` } },
		);
		const userCtx = createExecutionContext(
			MixedController.prototype.staffOnly,
			MixedController,
			{ headers: { authorization: `Bearer ${userToken}` } },
		);

		expect(guard.canActivate(adminCtx)).toBe(true);
		expect(guard.canActivate(trainerCtx)).toBe(true);
		expect(() => guard.canActivate(userCtx)).toThrow(ForbiddenException);
	});

	it("allows User, Trainer, and Admin on client-app routes", () => {
		const guard = createGuard();
		const userToken = signToken({ _id: "user-1", role: Role.User });
		const trainerToken = signToken({ _id: "trainer-1", role: Role.Trainer });
		const adminToken = signToken({ _id: "admin-1", role: Role.Admin });

		const userCtx = createExecutionContext(
			MixedController.prototype.clientAllowed,
			MixedController,
			{ headers: { authorization: `Bearer ${userToken}` } },
		);
		const trainerCtx = createExecutionContext(
			MixedController.prototype.clientAllowed,
			MixedController,
			{ headers: { authorization: `Bearer ${trainerToken}` } },
		);
		const adminCtx = createExecutionContext(
			MixedController.prototype.clientAllowed,
			MixedController,
			{ headers: { authorization: `Bearer ${adminToken}` } },
		);

		expect(guard.canActivate(userCtx)).toBe(true);
		expect(guard.canActivate(trainerCtx)).toBe(true);
		expect(guard.canActivate(adminCtx)).toBe(true);
	});

	it("treats the legacy 'Client' role as User, never as staff", () => {
		const guard = createGuard();
		const legacyToken = signToken({ _id: "legacy-1", role: "Client" });
		const request: Record<string, unknown> = {
			headers: { authorization: `Bearer ${legacyToken}` },
		};
		const contextFor = (handler: unknown) =>
			createExecutionContext(handler as never, MixedController, request);

		expect(
			guard.canActivate(contextFor(MixedController.prototype.clientAllowed)),
		).toBe(true);
		expect(request.user).toMatchObject({ _id: "legacy-1", role: Role.User });
		expect(() =>
			guard.canActivate(contextFor(MixedController.prototype.staffOnly)),
		).toThrow(ForbiddenException);
	});

	it("supports query ?token= fallback for SSE endpoints (allows Admin/Trainer, rejects User)", () => {
		const guard = createGuard();
		const adminToken = signToken({ _id: "admin-1", role: Role.Admin });
		const trainerToken = signToken({ _id: "trainer-1", role: Role.Trainer });
		const userToken = signToken({ _id: "user-1", role: Role.User });

		const adminReq: Record<string, unknown> = {
			headers: {},
			query: { token: adminToken },
		};
		const adminCtx = createExecutionContext(
			MixedController.prototype.staffOnly,
			MixedController,
			adminReq,
		);
		expect(guard.canActivate(adminCtx)).toBe(true);
		expect(adminReq.user).toMatchObject({ _id: "admin-1", role: Role.Admin });

		const trainerCtx = createExecutionContext(
			MixedController.prototype.staffOnly,
			MixedController,
			{ headers: {}, query: { token: trainerToken } },
		);
		expect(guard.canActivate(trainerCtx)).toBe(true);

		const userCtx = createExecutionContext(
			MixedController.prototype.staffOnly,
			MixedController,
			{ headers: {}, query: { token: userToken } },
		);
		expect(() => guard.canActivate(userCtx)).toThrow(ForbiddenException);
	});

	it("honors class-level @Roles and method-level overrides", () => {
		const guard = createGuard();
		const userToken = signToken({ _id: "user-1", role: Role.User });

		const inheritedCtx = createExecutionContext(
			AdminClassController.prototype.adminInherited,
			AdminClassController,
			{ headers: { authorization: `Bearer ${userToken}` } },
		);
		expect(() => guard.canActivate(inheritedCtx)).toThrow(ForbiddenException);

		const overrideCtx = createExecutionContext(
			AdminClassController.prototype.sharedOverride,
			AdminClassController,
			{ headers: { authorization: `Bearer ${userToken}` } },
		);
		expect(guard.canActivate(overrideCtx)).toBe(true);
	});

	it("rejects missing, malformed, or invalid tokens with 401 Unauthorized", () => {
		const guard = createGuard();

		const missingCtx = createExecutionContext(
			MixedController.prototype.adminOnly,
			MixedController,
			{ headers: {} },
		);
		expect(() => guard.canActivate(missingCtx)).toThrow(UnauthorizedException);

		const badSignatureToken = signToken(
			{ _id: "admin-1", role: Role.Admin },
			"wrong-secret",
		);
		const invalidCtx = createExecutionContext(
			MixedController.prototype.adminOnly,
			MixedController,
			{ headers: { authorization: `Bearer ${badSignatureToken}` } },
		);
		expect(() => guard.canActivate(invalidCtx)).toThrow(UnauthorizedException);
	});

	it("rejects tokens missing role claim with 403 Forbidden", () => {
		const guard = createGuard();
		const noRoleToken = signToken({ _id: "user-1" });
		const ctx = createExecutionContext(
			MixedController.prototype.clientAllowed,
			MixedController,
			{ headers: { authorization: `Bearer ${noRoleToken}` } },
		);

		expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
	});

	it("exposes canonical Admin, Trainer, and User roles consistently", () => {
		expect(Role).toEqual({
			Admin: "Admin",
			Trainer: "Trainer",
			User: "User",
		});
		expect(EClientRole.ADMIN).toBe("Admin");
		expect(EClientRole.TRAINER).toBe("Trainer");
		expect(EClientRole.CLIENT).toBe("User");
		expect(ROLES_KEY).toBe("roles");
	});
});

describe("ownership.utils", () => {
	it("identifies Admin and Trainer as staff roles", () => {
		expect(isStaffRole(Role.Admin)).toBe(true);
		expect(isStaffRole(Role.Trainer)).toBe(true);
		expect(isStaffRole(Role.User)).toBe(false);
		expect(isStaffRole(undefined)).toBe(false);
	});

	it("allows Admin and Trainer for any targetUserId", () => {
		expect(() =>
			assertSelfOrStaff({ _id: "admin-1", role: Role.Admin }, "client-99"),
		).not.toThrow();
		expect(() =>
			assertSelfOrStaff({ _id: "trainer-1", role: Role.Trainer }, "client-99"),
		).not.toThrow();
		expect(assertSelfOrAdmin).toBe(assertSelfOrStaff);
	});

	it("allows User only for their own targetUserId", () => {
		expect(() =>
			assertSelfOrStaff({ _id: "client-1", role: Role.User }, "client-1"),
		).not.toThrow();
		expect(() =>
			assertSelfOrStaff({ id: "client-1", role: Role.User }, "client-1"),
		).not.toThrow();
		expect(() =>
			assertSelfOrStaff({ _id: "client-1", role: Role.User }, "client-2"),
		).toThrow(ForbiddenException);
	});

	it("uses case-insensitive ID matching only on deny checks and keeps allow checks exact", async () => {
		const lowerId = "507f1f77bcf86cd799439011";
		const upperId = "507F1F77BCF86CD799439011";
		const otherId = "507f1f77bcf86cd799439012";

		expect(isSameUserId(lowerId, upperId)).toBe(true);
		expect(isSameUserId(lowerId, otherId)).toBe(false);
		expect(isSameUserId("", "")).toBe(false);
		expect(isSameUserId(undefined, lowerId)).toBe(false);
		expect(isSameUserId(lowerId, ` ${lowerId} `)).toBe(false);

		// Allow check (assertSelfOrStaff): requires exact casing
		expect(() =>
			assertSelfOrStaff({ _id: lowerId, role: Role.User }, lowerId),
		).not.toThrow();
		expect(() =>
			assertSelfOrStaff({ _id: lowerId, role: Role.User }, upperId),
		).toThrow(ForbiddenException);
		expect(() =>
			assertSelfOrStaff({ _id: lowerId, role: Role.User }, otherId),
		).toThrow(ForbiddenException);

		const lookup = {
			findOne: vi.fn().mockImplementation(async (id: string) => ({
				role: id.toLowerCase() === lowerId ? Role.Trainer : Role.Trainer,
			})),
		};
		// Deny check (allowSelf: false): rejects own id in any casing
		await expect(
			assertTrainerCanManageClient(
				{ _id: lowerId, role: Role.Trainer },
				upperId,
				lookup,
				{ allowSelf: false },
			),
		).rejects.toThrow(ForbiddenException);
		// Allow check (allowSelf: true): only exact casing matches self; uppercase is rejected
		await expect(
			assertTrainerCanManageClient(
				{ _id: lowerId, role: Role.Trainer },
				lowerId,
				lookup,
				{ allowSelf: true },
			),
		).resolves.toMatchObject({ role: Role.Trainer });
		await expect(
			assertTrainerCanManageClient(
				{ _id: lowerId, role: Role.Trainer },
				upperId,
				lookup,
				{ allowSelf: true },
			),
		).rejects.toThrow(ForbiddenException);
		await expect(
			assertTrainerCanManageClient(
				{ _id: lowerId, role: Role.Trainer },
				otherId,
				lookup,
				{ allowSelf: true },
			),
		).rejects.toThrow(ForbiddenException);
	});

	it("rejects missing user or missing user id", () => {
		expect(() => assertSelfOrStaff(undefined, "client-1")).toThrow(
			ForbiddenException,
		);
		expect(() =>
			assertSelfOrStaff({ role: Role.User }, "client-1"),
		).toThrow(ForbiddenException);
		expect(getAuthenticatedUserId(undefined)).toBeUndefined();
	});
});

describe("AuthMiddleware", () => {
	it("verifies JWT, attaches req.user, and calls next()", () => {
		const configService = {
			get: vi.fn().mockReturnValue(TEST_SECRET),
		};
		const middleware = new AuthMiddleware(configService as never);
		const token = signToken({ _id: "user-42", role: Role.User });
		const req: Record<string, unknown> = {
			method: "GET",
			headers: { authorization: `Bearer ${token}` },
		};
		const next = vi.fn();

		middleware.use(req as never, {} as never, next);

		expect(next).toHaveBeenCalledTimes(1);
		expect(req.user).toMatchObject({ _id: "user-42", role: Role.User });
	});

	it("skips auth on OPTIONS requests", () => {
		const middleware = new AuthMiddleware({ get: vi.fn() } as never);
		const next = vi.fn();

		middleware.use({ method: "OPTIONS", headers: {} } as never, {} as never, next);

		expect(next).toHaveBeenCalledTimes(1);
	});

	it("rejects requests without a token", () => {
		const middleware = new AuthMiddleware({
			get: vi.fn().mockReturnValue(TEST_SECRET),
		} as never);

		expect(() =>
			middleware.use({ method: "GET", headers: {} } as never, {} as never, vi.fn()),
		).toThrow(UnauthorizedException);
	});
});
