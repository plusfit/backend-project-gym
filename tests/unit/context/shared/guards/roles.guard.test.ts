import {
	ExecutionContext,
	ForbiddenException,
	Type,
	UnauthorizedException,
} from "@nestjs/common";
import { Reflector } from "@nestjs/core";
import jwt from "jsonwebtoken";
import { describe, expect, it, vi } from "vitest";

import { AuthMiddleware } from "../../../../../src/context/auth/middlewares/auth.middleware";
import { Role } from "../../../../../src/context/shared/constants/roles.constant";
import {
	assertSelfOrAdmin,
	getAuthenticatedUserId,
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

	@Roles(Role.Admin, Role.User)
	sharedOverride() {}
}

class MixedController {
	@Roles(Role.Admin)
	adminOnly() {}

	@Roles(Role.Admin, Role.User)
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

	it("rejects User with 403 Forbidden on admin-only routes", () => {
		const guard = createGuard();
		const token = signToken({ _id: "user-1", role: Role.User });
		const ctx = createExecutionContext(
			MixedController.prototype.adminOnly,
			MixedController,
			{ headers: { authorization: `Bearer ${token}` } },
		);

		expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
	});

	it("allows User and Admin on client-app routes", () => {
		const guard = createGuard();
		const userToken = signToken({ _id: "user-1", role: Role.User });
		const adminToken = signToken({ _id: "admin-1", role: Role.Admin });

		const userCtx = createExecutionContext(
			MixedController.prototype.clientAllowed,
			MixedController,
			{ headers: { authorization: `Bearer ${userToken}` } },
		);
		const adminCtx = createExecutionContext(
			MixedController.prototype.clientAllowed,
			MixedController,
			{ headers: { authorization: `Bearer ${adminToken}` } },
		);

		expect(guard.canActivate(userCtx)).toBe(true);
		expect(guard.canActivate(adminCtx)).toBe(true);
	});

	it("rejects legacy 'Client' role on standardized Admin/User routes", () => {
		const guard = createGuard();
		const legacyToken = signToken({ _id: "legacy-1", role: "Client" });
		const ctx = createExecutionContext(
			MixedController.prototype.clientAllowed,
			MixedController,
			{ headers: { authorization: `Bearer ${legacyToken}` } },
		);

		expect(() => guard.canActivate(ctx)).toThrow(ForbiddenException);
	});

	it("supports query ?token= fallback for SSE endpoints (allows Admin, rejects User)", () => {
		const guard = createGuard();
		const adminToken = signToken({ _id: "admin-1", role: Role.Admin });
		const userToken = signToken({ _id: "user-1", role: Role.User });

		const adminReq: Record<string, unknown> = {
			headers: {},
			query: { token: adminToken },
		};
		const adminCtx = createExecutionContext(
			MixedController.prototype.adminOnly,
			MixedController,
			adminReq,
		);
		expect(guard.canActivate(adminCtx)).toBe(true);
		expect(adminReq.user).toMatchObject({ _id: "admin-1", role: Role.Admin });

		const userCtx = createExecutionContext(
			MixedController.prototype.adminOnly,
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

	it("exposes only Admin and User in Role constant", () => {
		expect(Role).toEqual({ Admin: "Admin", User: "User" });
		expect(ROLES_KEY).toBe("roles");
	});
});

describe("ownership.utils", () => {
	it("allows Admin for any targetUserId", () => {
		expect(() =>
			assertSelfOrAdmin({ _id: "admin-1", role: Role.Admin }, "client-99"),
		).not.toThrow();
	});

	it("allows User only for their own targetUserId", () => {
		expect(() =>
			assertSelfOrAdmin({ _id: "client-1", role: Role.User }, "client-1"),
		).not.toThrow();
		expect(() =>
			assertSelfOrAdmin({ id: "client-1", role: Role.User }, "client-1"),
		).not.toThrow();
		expect(() =>
			assertSelfOrAdmin({ _id: "client-1", role: Role.User }, "client-2"),
		).toThrow(ForbiddenException);
	});

	it("rejects missing user or missing user id", () => {
		expect(() => assertSelfOrAdmin(undefined, "client-1")).toThrow(
			ForbiddenException,
		);
		expect(() =>
			assertSelfOrAdmin({ role: Role.User }, "client-1"),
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
