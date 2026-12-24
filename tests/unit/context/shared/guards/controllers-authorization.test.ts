import { ExecutionContext, ForbiddenException, Type } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import jwt from "jsonwebtoken";
import { describe, expect, it, vi } from "vitest";

import { Role } from "../../../../../src/context/shared/constants/roles.constant";
import { EClientRole } from "../../../../../src/context/shared/enums/clients-role.enum";
import { ROLES_KEY } from "../../../../../src/context/shared/guards/roles/roles.decorator";
import { RolesGuard } from "../../../../../src/context/shared/guards/roles/roles.guard";

/**
 * Stub services that transitively import axios/firebase/mongoose so that
 * running under Vitest's `isolate: false` never caches real axios before
 * notification specs that call `vi.mock("axios")`.
 */
vi.mock("../../../../../src/context/auth/auth.service", () => ({
	AuthService: class AuthService {},
}));
vi.mock("../../../../../src/context/clients/clients.service", () => ({
	ClientsService: class ClientsService {},
}));
vi.mock("../../../../../src/context/clients/services/daily-decrement.service", () => ({
	DailyDecrementService: class DailyDecrementService {},
}));
vi.mock("../../../../../src/context/clients/services/yearly-points-reset.service", () => ({
	YearlyPointsResetService: class YearlyPointsResetService {},
}));
vi.mock("../../../../../src/context/notifications/notifications.service", () => ({
	NotificationsService: class NotificationsService {},
}));
vi.mock("../../../../../src/context/notifications/services/inactivity-check.service", () => ({
	InactivityCheckService: class InactivityCheckService {},
}));
vi.mock("../../../../../src/context/onboarding/onboarding.service", () => ({
	OnboardingService: class OnboardingService {},
}));
vi.mock("../../../../../src/context/plans/plans.service", () => ({
	PlansService: class PlansService {},
}));
vi.mock("../../../../../src/context/rewards/rewards.service", () => ({
	RewardsService: class RewardsService {},
}));
vi.mock("../../../../../src/context/routines/services/routines.service", () => ({
	RoutinesService: class RoutinesService {},
}));
vi.mock("../../../../../src/context/routines/services/sub-routines.service", () => ({
	SubRoutinesService: class SubRoutinesService {},
}));
vi.mock("../../../../../src/context/schedules/schedules.service", () => ({
	SchedulesService: class SchedulesService {},
}));
vi.mock("axios", () => ({
	default: { get: vi.fn(), post: vi.fn(), isCancel: vi.fn(), CancelToken: { source: vi.fn() } },
}));

import { AuthController } from "../../../../../src/context/auth/auth.controller";
import { CategoriesController } from "../../../../../src/context/categories/categories.controller";
import { AvailableDaysController } from "../../../../../src/context/clients/available-days.controller";
import { ClientsController } from "../../../../../src/context/clients/clients.controller";
import { ConfigController } from "../../../../../src/context/config/config.controller";
import { ExercisesController } from "../../../../../src/context/exercises/exercises.controller";
import { FeedbackController } from "../../../../../src/context/feedback/feedback.controller";
import { GymAccessController } from "../../../../../src/context/gym-access/gym-access.controller";
import { NotificationsController } from "../../../../../src/context/notifications/notifications.controller";
import { WhatsAppController } from "../../../../../src/context/notifications/whatsapp.controller";
import { OnboardingController } from "../../../../../src/context/onboarding/onboarding.controller";
import { OrganizationsController } from "../../../../../src/context/organizations/organizations.controller";
import { PaymentsController } from "../../../../../src/context/payments/payments.controller";
import { PlansController } from "../../../../../src/context/plans/plans.controller";
import { ProductsController } from "../../../../../src/context/products/products.controller";
import { RewardsController } from "../../../../../src/context/rewards/rewards.controller";
import { RoutinesController } from "../../../../../src/context/routines/routines.controller";
import { SchedulesController } from "../../../../../src/context/schedules/schedules.controller";

const reflector = new Reflector();
const TEST_SECRET = "test-controller-auth-secret";

type ControllerClass = Type<unknown>;

function getEffectiveRoles(
	controller: ControllerClass,
	methodName: string,
): string[] | undefined {
	const handler = controller.prototype[methodName];
	expect(handler, `Missing method ${controller.name}.${methodName}`).toBeTypeOf("function");
	return reflector.getAllAndOverride<string[]>(ROLES_KEY, [handler, controller]);
}

function hasRolesGuard(controller: ControllerClass, methodName: string): boolean {
	const handler = controller.prototype[methodName];
	const methodGuards: ControllerClass[] = Reflect.getMetadata(GUARDS_METADATA, handler) ?? [];
	const classGuards: ControllerClass[] = Reflect.getMetadata(GUARDS_METADATA, controller) ?? [];
	return [...classGuards, ...methodGuards].includes(RolesGuard);
}

function runGuardForRoute(
	controller: ControllerClass,
	methodName: string,
	role: string,
): boolean {
	const guard = new RolesGuard(reflector, {
		get: vi.fn().mockReturnValue(TEST_SECRET),
	} as never);
	const token = jwt.sign({ _id: "actor-1", role }, TEST_SECRET, { expiresIn: "1h" });
	const ctx = {
		getHandler: () => controller.prototype[methodName],
		getClass: () => controller,
		switchToHttp: () => ({
			getRequest: () => ({ headers: { authorization: `Bearer ${token}` } }),
		}),
	} as unknown as ExecutionContext;
	return guard.canActivate(ctx);
}

describe("Controller role metadata matrix", () => {
	// Strictly Admin-only: Payments, Config, Organizations, Invitation-code config, Schedule config, Client password
	const adminOnlyRoutes: Array<[ControllerClass, string]> = [
		// Auth (configuration / invitation-code management)
		[AuthController, "generateInvitationCode"],
		[AuthController, "getCurrentInvitationCode"],
		// Clients (sensitive password access)
		[ClientsController, "getClientPassword"],
		// Config
		[ConfigController, "create"],
		[ConfigController, "getConfigs"],
		[ConfigController, "update"],
		// Organizations
		[OrganizationsController, "create"],
		[OrganizationsController, "findAll"],
		[OrganizationsController, "findOne"],
		[OrganizationsController, "update"],
		[OrganizationsController, "remove"],
		// Payments
		[PaymentsController, "create"],
		[PaymentsController, "findAll"],
		[PaymentsController, "getSummaryByDateRange"],
		[PaymentsController, "searchByClientName"],
		[PaymentsController, "findById"],
		[PaymentsController, "updateAmount"],
		[PaymentsController, "delete"],
		// Schedules (system configuration)
		[SchedulesController, "populateSchedulesByConfig"],
		[SchedulesController, "updateScheduleConfig"],
	];

	// Staff (Admin + Trainer): all other operational/admin routes
	const staffOnlyRoutes: Array<[ControllerClass, string]> = [
		// Categories
		[CategoriesController, "findAll"],
		[CategoriesController, "findOne"],
		[CategoriesController, "remove"],
		// AvailableDays
		[AvailableDaysController, "addAvailableDays"],
		[AvailableDaysController, "updateAvailableDays"],
		[AvailableDaysController, "manualDecrement"],
		[AvailableDaysController, "manualPointsReset"],
		[AvailableDaysController, "manualPointsResetClient"],
		[AvailableDaysController, "getPointsStats"],
		[AvailableDaysController, "manualDecrementClient"],
		// Clients
		[ClientsController, "exportCsv"],
		[ClientsController, "getListClients"],
		[ClientsController, "getActiveClientsCount"],
		[ClientsController, "findAll"],
		[ClientsController, "create"],
		[ClientsController, "toggleDisabled"],
		[ClientsController, "remove"],
		// Exercises
		[ExercisesController, "create"],
		[ExercisesController, "findAll"],
		[ExercisesController, "update"],
		// Feedback
		[FeedbackController, "findAll"],
		[FeedbackController, "updateStatus"],
		// GymAccess
		[GymAccessController, "getHistory"],
		[GymAccessController, "getStats"],
		[GymAccessController, "getClientHistory"],
		// Notifications
		[NotificationsController, "create"],
		[NotificationsController, "findAll"],
		[NotificationsController, "bulkUpload"],
		[NotificationsController, "bulkSend"],
		[NotificationsController, "testSend"],
		[NotificationsController, "getBulkStatus"],
		[NotificationsController, "update"],
		[NotificationsController, "remove"],
		[NotificationsController, "checkInactivity"],
		[NotificationsController, "deleteOldNotifications"],
		// WhatsApp (Notifications bulk-send workflow)
		[WhatsAppController, "getStatus"],
		[WhatsAppController, "logout"],
		[WhatsAppController, "qrStream"],
		// Onboarding
		[OnboardingController, "findAll"],
		[OnboardingController, "remove"],
		// Plans
		[PlansController, "create"],
		[PlansController, "getPlans"],
		[PlansController, "findAssignableClientsBasedOnPlan"],
		[PlansController, "update"],
		[PlansController, "remove"],
		[PlansController, "findClientsByPlanId"],
		[PlansController, "assignPlanToUser"],
		// Products
		[ProductsController, "createProduct"],
		[ProductsController, "getProducts"],
		// Rewards
		[RewardsController, "create"],
		[RewardsController, "findAll"],
		[RewardsController, "findOne"],
		[RewardsController, "update"],
		[RewardsController, "toggleDisabled"],
		[RewardsController, "remove"],
		[RewardsController, "getHistorialExchanges"],
		[RewardsController, "findExchange"],
		[RewardsController, "updateExchangeStatus"],
		// Routines
		[RoutinesController, "createRoutine"],
		[RoutinesController, "delete"],
		[RoutinesController, "update"],
		[RoutinesController, "assignRoutineToClient"],
		[RoutinesController, "createSubRoutine"],
		[RoutinesController, "deleteSubRoutine"],
		[RoutinesController, "findAllSubRoutines"],
		[RoutinesController, "updateSubRoutine"],
		[RoutinesController, "deleteExercise"],
		[RoutinesController, "getRoutinesBySubRoutine"],
		// Schedules (operational)
		[SchedulesController, "create"],
		[SchedulesController, "findEnabledSchedules"],
		[SchedulesController, "update"],
		[SchedulesController, "remove"],
		[SchedulesController, "removeAllClientSchedules"],
		[SchedulesController, "toggleDayDisabled"],
		[SchedulesController, "getDisabledDays"],
		[SchedulesController, "toggleScheduleDisabled"],
	];

	const clientAndStaffRoutes: Array<[ControllerClass, string]> = [
		[AvailableDaysController, "getClientAvailableDays"],
		[ClientsController, "findOne"],
		[ClientsController, "validatePassword"],
		[ClientsController, "updateAvatar"],
		[ClientsController, "update"],
		[ExercisesController, "findOne"],
		[FeedbackController, "create"],
		[OnboardingController, "create"],
		[OnboardingController, "findOne"],
		[OnboardingController, "update"],
		[OnboardingController, "updateStep1"],
		[OnboardingController, "updateStep2"],
		[OnboardingController, "updateStep3"],
		[OnboardingController, "assignPlan"],
		[OnboardingController, "assignPlanForCurrentUser"],
		[PlansController, "findOne"],
		[PlansController, "findByUserId"],
		[RewardsController, "getCatalog"],
		[RewardsController, "realizarExchange"],
		[RewardsController, "getExchangesClient"],
		[RoutinesController, "findAllRoutines"],
		[RoutinesController, "findOneRoutine"],
		[RoutinesController, "findOneSubRoutine"],
		[SchedulesController, "findAll"],
		[SchedulesController, "findOne"],
		[SchedulesController, "assignClientToSchedule"],
		[SchedulesController, "deleteClientFromSchedule"],
		[SchedulesController, "getUserScheduleDays"],
	];

	const publicRoutes: Array<[ControllerClass, string]> = [
		[AuthController, "register"],
		[AuthController, "login"],
		[AuthController, "refreshToken"],
		[AuthController, "googleLogin"],
		[AuthController, "validateInvitationCode"],
		[ClientsController, "validateClientByCI"],
		[GymAccessController, "validateAccess"],
	];

	it.each(adminOnlyRoutes)(
		"protects %s.%s with RolesGuard and Role.Admin ONLY (rejects Trainer and User)",
		(controller, method) => {
			expect(hasRolesGuard(controller, method)).toBe(true);
			expect(getEffectiveRoles(controller, method)).toEqual([Role.Admin]);
			expect(runGuardForRoute(controller, method, Role.Admin)).toBe(true);
			expect(() => runGuardForRoute(controller, method, Role.Trainer)).toThrow(
				ForbiddenException,
			);
			expect(() => runGuardForRoute(controller, method, Role.User)).toThrow(
				ForbiddenException,
			);
		},
	);

	it.each(staffOnlyRoutes)(
		"protects %s.%s with RolesGuard for Admin and Trainer (rejects User)",
		(controller, method) => {
			expect(hasRolesGuard(controller, method)).toBe(true);
			const roles = getEffectiveRoles(controller, method);
			expect([...(roles ?? [])].sort()).toEqual([Role.Admin, Role.Trainer]);
			expect(runGuardForRoute(controller, method, Role.Admin)).toBe(true);
			expect(runGuardForRoute(controller, method, Role.Trainer)).toBe(true);
			expect(() => runGuardForRoute(controller, method, Role.User)).toThrow(
				ForbiddenException,
			);
		},
	);

	it.each(clientAndStaffRoutes)(
		"allows Admin, Trainer, and User on %s.%s with RolesGuard",
		(controller, method) => {
			expect(hasRolesGuard(controller, method)).toBe(true);
			const roles = getEffectiveRoles(controller, method);
			expect([...(roles ?? [])].sort()).toEqual([Role.Admin, Role.Trainer, Role.User]);
		},
	);

	it.each(publicRoutes)(
		"keeps public endpoint %s.%s accessible without RolesGuard",
		(controller, method) => {
			expect(hasRolesGuard(controller, method)).toBe(false);
			expect(getEffectiveRoles(controller, method)).toBeUndefined();
		},
	);
});

describe("Controller ownership and Trainer privilege escalation protections", () => {
	const userA = { _id: "user-a", role: Role.User };
	const trainer = { _id: "trainer-1", role: Role.Trainer };
	const admin = { _id: "admin-1", role: Role.Admin };

	it("ClientsController enforces User ownership and blocks User privileged fields", async () => {
		const clientsService = {
			findOne: vi.fn().mockResolvedValue({ _id: "user-a", role: Role.User }),
			update: vi.fn().mockResolvedValue({ _id: "user-a" }),
			updateAvatar: vi.fn().mockResolvedValue({ _id: "user-a" }),
			validateClientPassword: vi.fn().mockResolvedValue(true),
		};
		const controller = new ClientsController(clientsService as never);

		expect(() => controller.findOne("user-b", userA)).toThrow(ForbiddenException);
		expect(() => controller.findOne("user-a", userA)).not.toThrow();
		expect(() => controller.findOne("user-b", trainer)).not.toThrow();
		expect(() => controller.findOne("user-b", admin)).not.toThrow();

		await expect(
			controller.update("user-b", { isOnboardingCompleted: true }, userA),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update("user-a", { role: EClientRole.ADMIN }, userA),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update("user-a", { availablePoints: 999 }, userA),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update("user-a", { isOnboardingCompleted: true }, userA),
		).resolves.toEqual({ _id: "user-a" });
	});

	it("ClientsController prevents Trainer from creating Admin/Trainer, changing roles, touching Admin/other Trainer accounts, or disabling/deleting self", async () => {
		const clientsById: Record<string, { _id: string; role: string }> = {
			"user-a": { _id: "user-a", role: Role.User },
			"trainer-1": { _id: "trainer-1", role: Role.Trainer },
			"trainer-2": { _id: "trainer-2", role: Role.Trainer },
			"admin-target": { _id: "admin-target", role: Role.Admin },
		};
		const clientsService = {
			findOne: vi.fn().mockImplementation(async (id: string) => clientsById[id] ?? null),
			create: vi.fn().mockResolvedValue({ _id: "new-user", role: Role.User }),
			update: vi.fn().mockResolvedValue({ _id: "user-a" }),
			getClientPlainPassword: vi.fn().mockResolvedValue("secret123"),
			validateClientPassword: vi.fn().mockResolvedValue(true),
			updateAvatar: vi.fn().mockResolvedValue({ _id: "user-a" }),
			toggleDisabled: vi.fn().mockResolvedValue({ _id: "user-a", disabled: true }),
			remove: vi.fn().mockResolvedValue({ deleted: true }),
		};
		const controller = new ClientsController(clientsService as never);

		// POST /clients/create: Trainer cannot create Admin or Trainer, but can create User
		expect(() =>
			controller.create({ email: "a@b.com", role: EClientRole.ADMIN }, trainer),
		).toThrow(ForbiddenException);
		expect(() =>
			controller.create({ email: "t@b.com", role: EClientRole.TRAINER }, trainer),
		).toThrow(ForbiddenException);
		expect(() =>
			controller.create({ email: "u@b.com", role: EClientRole.CLIENT }, trainer),
		).not.toThrow();
		expect(() =>
			controller.create({ email: "u2@b.com" }, trainer),
		).not.toThrow();
		expect(() =>
			controller.create({ email: "a@b.com", role: EClientRole.ADMIN }, admin),
		).not.toThrow();

		// PATCH /clients/:id: Trainer cannot promote/change roles or mutate Admin or another Trainer
		await expect(
			controller.update("user-a", { role: EClientRole.ADMIN }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update("user-a", { role: EClientRole.TRAINER }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update("trainer-1", { role: EClientRole.ADMIN }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update("trainer-1", { role: EClientRole.CLIENT }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update("trainer-2", { userInfo: { name: "Other" } }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update("trainer-2", { role: EClientRole.CLIENT }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update("admin-target", { userInfo: { name: "Hacked" } }, trainer),
		).rejects.toThrow(ForbiddenException);
		// Trainer CAN update a User client and their OWN profile (including with unchanged role: "Trainer")
		await expect(
			controller.update("user-a", { userInfo: { name: "Juan" } }, trainer),
		).resolves.toEqual({ _id: "user-a" });
		await expect(
			controller.update("user-a", { role: EClientRole.CLIENT }, trainer),
		).resolves.toEqual({ _id: "user-a" });
		await expect(
			controller.update(
				"trainer-1",
				{ role: EClientRole.TRAINER, userInfo: { name: "Self Trainer" } },
				trainer,
			),
		).resolves.toEqual({ _id: "user-a" });
		await expect(
			controller.update("trainer-1", { userInfo: { name: "Self Trainer" } }, trainer),
		).resolves.toEqual({ _id: "user-a" });
		// Admin CAN modify Admin/Trainer accounts and assign roles
		await expect(
			controller.update("user-a", { role: EClientRole.ADMIN }, admin),
		).resolves.toEqual({ _id: "user-a" });
		await expect(
			controller.update("trainer-2", { userInfo: { name: "Edited Trainer" } }, admin),
		).resolves.toEqual({ _id: "user-a" });
		await expect(
			controller.update("admin-target", { userInfo: { name: "Admin" } }, admin),
		).resolves.toEqual({ _id: "user-a" });

		// GET :id/password is Admin-only via RolesGuard (checked in adminOnlyRoutes above); verify handler works for Admin
		await expect(
			controller.getClientPassword("user-a"),
		).resolves.toMatchObject({ hasPassword: true });

		// PATCH :id/disabled: Trainer blocked on Admin, other Trainer, and self; allowed on User; Admin allowed on all
		await expect(
			controller.toggleDisabled("admin-target", true, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.toggleDisabled("trainer-2", true, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.toggleDisabled("trainer-1", true, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.toggleDisabled("user-a", true, trainer),
		).resolves.toMatchObject({ disabled: true });
		await expect(
			controller.toggleDisabled("trainer-2", true, admin),
		).resolves.toMatchObject({ disabled: true });

		// DELETE :id: Trainer blocked on Admin, other Trainer, and self; allowed on User; Admin allowed on all
		await expect(
			controller.remove("admin-target", trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.remove("trainer-2", trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.remove("trainer-1", trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.remove("user-a", trainer),
		).resolves.toMatchObject({ deleted: true });
		await expect(
			controller.remove("trainer-2", admin),
		).resolves.toMatchObject({ deleted: true });

		// PATCH :id/avatar: Trainer blocked on Admin and other Trainer; allowed on self and User; Admin allowed on all
		await expect(
			controller.updateAvatar("admin-target", { avatarUrl: "https://x" }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.updateAvatar("trainer-2", { avatarUrl: "https://x" }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.updateAvatar("trainer-1", { avatarUrl: "https://x" }, trainer),
		).resolves.toEqual({ _id: "user-a" });
		await expect(
			controller.updateAvatar("user-a", { avatarUrl: "https://x" }, trainer),
		).resolves.toEqual({ _id: "user-a" });
		await expect(
			controller.updateAvatar("trainer-2", { avatarUrl: "https://x" }, admin),
		).resolves.toEqual({ _id: "user-a" });

		// POST :id/validate-password: Trainer blocked on Admin and other Trainer; allowed on self and User; Admin allowed on all
		await expect(
			controller.validatePassword("admin-target", { password: "x" }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.validatePassword("trainer-2", { password: "x" }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.validatePassword("trainer-1", { password: "x" }, trainer),
		).resolves.toEqual({ isValid: true });
		await expect(
			controller.validatePassword("user-a", { password: "x" }, trainer),
		).resolves.toEqual({ isValid: true });
		await expect(
			controller.validatePassword("trainer-2", { password: "x" }, admin),
		).resolves.toEqual({ isValid: true });
	});

	it("AvailableDaysController enforces ownership for User and allows Trainer/Admin", async () => {
		const clientsService = {
			getClientAvailableDays: vi.fn().mockResolvedValue({ availableDays: 5 }),
		};
		const controller = new AvailableDaysController(
			{} as never,
			{} as never,
			clientsService as never,
		);

		await expect(
			controller.getClientAvailableDays("user-b", userA),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.getClientAvailableDays("user-a", userA),
		).resolves.toEqual({ availableDays: 5 });
		await expect(
			controller.getClientAvailableDays("user-b", trainer),
		).resolves.toEqual({ availableDays: 5 });
		await expect(
			controller.getClientAvailableDays("user-b", admin),
		).resolves.toEqual({ availableDays: 5 });
	});

	it("OnboardingController enforces ownership for User and allows Trainer/Admin", () => {
		const onboardingService = {
			create: vi.fn(),
			findByUserId: vi.fn(),
			update: vi.fn(),
			updateStep: vi.fn(),
			assignPlanBasedOnOnboarding: vi.fn(),
		};
		const controller = new OnboardingController(onboardingService as never);

		expect(() =>
			controller.create({ userId: "user-b", step: 1 } as never, userA),
		).toThrow(ForbiddenException);
		expect(() => controller.findOne("user-b", userA)).toThrow(ForbiddenException);
		expect(() => controller.update("user-b", {} as never, userA)).toThrow(
			ForbiddenException,
		);
		expect(() => controller.updateStep1("user-b", {} as never, userA)).toThrow(
			ForbiddenException,
		);
		expect(() => controller.updateStep2("user-b", {} as never, userA)).toThrow(
			ForbiddenException,
		);
		expect(() => controller.updateStep3("user-b", {} as never, userA)).toThrow(
			ForbiddenException,
		);
		expect(() => controller.assignPlan("user-b", userA)).toThrow(
			ForbiddenException,
		);

		expect(() => controller.updateStep1("user-a", {} as never, userA)).not.toThrow();
		expect(() => controller.updateStep1("user-b", {} as never, trainer)).not.toThrow();
		expect(() => controller.updateStep1("user-b", {} as never, admin)).not.toThrow();
	});

	it("SchedulesController enforces ownership for User and allows Trainer/Admin staff actions", () => {
		const schedulesService = {
			assignClientToSchedule: vi.fn(),
			deleteClientFromSchedule: vi.fn(),
			getUserScheduleDays: vi.fn(),
		};
		const controller = new SchedulesController(schedulesService as never);

		expect(() =>
			controller.assignClientToSchedule("sched-1", { clients: ["user-b"] }, userA),
		).toThrow(ForbiddenException);
		expect(() =>
			controller.assignClientToSchedule(
				"sched-1",
				{ clients: ["user-a", "user-b"] },
				userA,
			),
		).toThrow(ForbiddenException);
		expect(() =>
			controller.assignClientToSchedule("sched-1", { clients: ["user-a"] }, userA),
		).not.toThrow();
		expect(() =>
			controller.assignClientToSchedule(
				"sched-1",
				{ clients: ["user-a", "user-b"] },
				trainer,
			),
		).not.toThrow();
		expect(() =>
			controller.assignClientToSchedule(
				"sched-1",
				{ clients: ["user-a", "user-b"] },
				admin,
			),
		).not.toThrow();

		expect(() =>
			controller.deleteClientFromSchedule("sched-1", "user-b", userA),
		).toThrow(ForbiddenException);
		expect(() =>
			controller.deleteClientFromSchedule("sched-1", "user-a", userA),
		).not.toThrow();
		expect(schedulesService.deleteClientFromSchedule).toHaveBeenCalledWith(
			"sched-1",
			"user-a",
			true,
		);

		expect(() =>
			controller.deleteClientFromSchedule("sched-1", "user-b", trainer),
		).not.toThrow();
		expect(schedulesService.deleteClientFromSchedule).toHaveBeenLastCalledWith(
			"sched-1",
			"user-b",
			false,
		);

		expect(() =>
			controller.getUserScheduleDays("user-b", userA),
		).toThrow(ForbiddenException);
		expect(() =>
			controller.getUserScheduleDays("user-b", trainer),
		).not.toThrow();
	});

	it("RewardsController enforces ownership for User and allows Trainer/Admin", async () => {
		const rewardsService = {
			performExchange: vi
				.fn()
				.mockResolvedValue({ success: true, message: "ok" }),
			findExchangesByClientId: vi.fn().mockResolvedValue([]),
		};
		const controller = new RewardsController(rewardsService as never);

		await expect(
			controller.realizarExchange(
				{ rewardId: "r-1", clientId: "user-b" },
				userA,
			),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.realizarExchange(
				{ rewardId: "r-1", clientId: "user-a", adminId: "spoof" },
				userA,
			),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.realizarExchange(
				{ rewardId: "r-1", clientId: "user-a" },
				userA,
			),
		).resolves.toMatchObject({ success: true });
		await expect(
			controller.realizarExchange(
				{ rewardId: "r-1", clientId: "user-b", adminId: "trainer-1" },
				trainer,
			),
		).resolves.toMatchObject({ success: true });

		await expect(
			controller.getExchangesClient("user-b", userA),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.getExchangesClient("user-b", trainer),
		).resolves.toMatchObject({ success: true, data: [] });
	});

	it("PlansController enforces ownership on GET user/:userId for User and allows Trainer/Admin", () => {
		const plansService = { findByUserId: vi.fn() };
		const controller = new PlansController(plansService as never, {} as never);

		expect(() => controller.findByUserId("user-b", userA)).toThrow(
			ForbiddenException,
		);
		expect(() => controller.findByUserId("user-a", userA)).not.toThrow();
		expect(() => controller.findByUserId("user-b", trainer)).not.toThrow();
		expect(() => controller.findByUserId("user-b", admin)).not.toThrow();
	});
});
