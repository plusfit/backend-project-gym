import {
	BadRequestException,
	type ExecutionContext,
	ForbiddenException,
	type Type,
	ValidationPipe,
} from "@nestjs/common";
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
vi.mock("axios");

import { AuthController } from "../../../../../src/context/auth/auth.controller";
import { CategoriesController } from "../../../../../src/context/categories/categories.controller";
import { AvailableDaysController } from "../../../../../src/context/clients/available-days.controller";
import { ClientsController } from "../../../../../src/context/clients/clients.controller";
import { UpdateClientDto } from "../../../../../src/context/clients/dto/update-client.dto";
import { ConfigController } from "../../../../../src/context/config/config.controller";
import { ExercisesController } from "../../../../../src/context/exercises/exercises.controller";
import { FeedbackController } from "../../../../../src/context/feedback/feedback.controller";
import { GymAccessController } from "../../../../../src/context/gym-access/gym-access.controller";
import { NotificationCampaignsController } from "../../../../../src/context/notification-campaigns/notification-campaigns.controller";
import { NotificationsController } from "../../../../../src/context/notifications/notifications.controller";
import { WhatsAppController } from "../../../../../src/context/notifications/whatsapp.controller";
import {
	HealthInfoDto,
	PersonalInfoDto,
	TrainingPreferencesDto,
} from "../../../../../src/context/onboarding/dto/create-onboarding.dto";
import { UpdateOnboardingDto } from "../../../../../src/context/onboarding/dto/update-onboarding.dto";
import { OnboardingController } from "../../../../../src/context/onboarding/onboarding.controller";
import { OrganizationsController } from "../../../../../src/context/organizations/organizations.controller";
import { PaymentsController } from "../../../../../src/context/payments/payments.controller";
import { PlansController } from "../../../../../src/context/plans/plans.controller";
import { ProductsController } from "../../../../../src/context/products/products.controller";
import { RewardsController } from "../../../../../src/context/rewards/rewards.controller";
import { RoutinesController } from "../../../../../src/context/routines/routines.controller";
import { UpdateScheduleDto } from "../../../../../src/context/schedules/dto/update-schedule.dto";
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
		// Legacy notification queue
		[NotificationsController, "findAll"],
		[NotificationsController, "markSent"],
		[NotificationsController, "undoSent"],
		[NotificationsController, "checkInactivity"],
		// Automatic WhatsApp mass send
		[NotificationsController, "bulkUpload"],
		[NotificationsController, "bulkSend"],
		[NotificationsController, "testSend"],
		[NotificationsController, "getBulkStatus"],
		[WhatsAppController, "getStatus"],
		[WhatsAppController, "logout"],
		[WhatsAppController, "qrStream"],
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
		// Creating plans and products requires setting a price.
		[PlansController, "create"],
		[ProductsController, "createProduct"],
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
		[ClientsController, "getLastContact"],
		// Notification campaigns
		[NotificationCampaignsController, "create"],
		[NotificationCampaignsController, "list"],
		[NotificationCampaignsController, "detail"],
		[NotificationCampaignsController, "addRecipients"],
		[NotificationCampaignsController, "removeRecipient"],
		[NotificationCampaignsController, "restoreRecipient"],
		[NotificationCampaignsController, "markSent"],
		[NotificationCampaignsController, "undoSent"],
		[NotificationCampaignsController, "close"],
		[NotificationCampaignsController, "reopen"],
		[NotificationsController, "update"],
		[NotificationsController, "remove"],
		[NotificationsController, "deleteOldNotifications"],
		// Onboarding
		[OnboardingController, "findAll"],
		[OnboardingController, "remove"],
		// Plans
		[PlansController, "getPlans"],
		[PlansController, "findAssignableClientsBasedOnPlan"],
		[PlansController, "update"],
		[PlansController, "remove"],
		[PlansController, "findClientsByPlanId"],
		[PlansController, "assignPlanToUser"],
		// Products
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
		const controller = new ClientsController(clientsService as never, {} as never);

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
		const controller = new ClientsController(clientsService as never, {} as never);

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

	it("OnboardingController enforces ownership for User and allows Trainer/Admin", async () => {
		const onboardingService = {
			create: vi.fn().mockResolvedValue({}),
			findByUserId: vi.fn().mockResolvedValue({}),
			update: vi.fn().mockResolvedValue({}),
			updateStep: vi.fn().mockResolvedValue({}),
			assignPlanBasedOnOnboarding: vi.fn().mockResolvedValue({}),
		};
		const clientsService = {
			findOne: vi.fn().mockResolvedValue({ _id: "user-b", role: Role.User }),
		};
		const controller = new OnboardingController(
			onboardingService as never,
			clientsService as never,
		);

		await expect(
			controller.create({ userId: "user-b", step: 1 } as never, userA),
		).rejects.toThrow(ForbiddenException);
		expect(() => controller.findOne("user-b", userA)).toThrow(ForbiddenException);
		await expect(
			controller.update("user-b", {} as never, userA),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.updateStep1("user-b", {} as never, userA),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.updateStep2("user-b", {} as never, userA),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.updateStep3("user-b", {} as never, userA),
		).rejects.toThrow(ForbiddenException);
		await expect(controller.assignPlan("user-b", userA)).rejects.toThrow(
			ForbiddenException,
		);

		await expect(
			controller.updateStep1("user-a", {} as never, userA),
		).resolves.toBeDefined();
		await expect(
			controller.updateStep1("user-b", {} as never, trainer),
		).resolves.toBeDefined();
		await expect(
			controller.updateStep1("user-b", {} as never, admin),
		).resolves.toBeDefined();
	});

	it("SchedulesController enforces ownership for User and allows Trainer/Admin staff actions", async () => {
		const schedulesService = {
			assignClientToSchedule: vi.fn().mockResolvedValue({}),
			deleteClientFromSchedule: vi.fn().mockResolvedValue({}),
			getUserScheduleDays: vi.fn().mockResolvedValue({}),
		};
		const clientsService = {
			findOne: vi.fn().mockResolvedValue({ _id: "user-b", role: Role.User }),
		};
		const controller = new SchedulesController(
			schedulesService as never,
			clientsService as never,
		);

		await expect(
			controller.assignClientToSchedule("sched-1", { clients: ["user-b"] }, userA),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.assignClientToSchedule(
				"sched-1",
				{ clients: ["user-a", "user-b"] },
				userA,
			),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.assignClientToSchedule("sched-1", { clients: ["user-a"] }, userA),
		).resolves.toBeDefined();
		await expect(
			controller.assignClientToSchedule(
				"sched-1",
				{ clients: ["user-a", "user-b"] },
				trainer,
			),
		).resolves.toBeDefined();
		await expect(
			controller.assignClientToSchedule(
				"sched-1",
				{ clients: ["user-a", "user-b"] },
				admin,
			),
		).resolves.toBeDefined();

		await expect(
			controller.deleteClientFromSchedule("sched-1", "user-b", userA),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.deleteClientFromSchedule("sched-1", "user-a", userA),
		).resolves.toBeDefined();
		expect(schedulesService.deleteClientFromSchedule).toHaveBeenCalledWith(
			"sched-1",
			"user-a",
			true,
		);

		await expect(
			controller.deleteClientFromSchedule("sched-1", "user-b", trainer),
		).resolves.toBeDefined();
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
		const clientsService = {
			findOne: vi.fn().mockResolvedValue({ _id: "user-b", role: Role.User }),
		};
		const controller = new RewardsController(
			rewardsService as never,
			clientsService as never,
		);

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

	it("Blocks Trainer from modifying Admin or another Trainer across ALL other client-mutating controllers while allowing self, User, and Admin", async () => {
		const clientsById: Record<string, { _id: string; role: string; routineId?: string }> = {
			"user-a": { _id: "user-a", role: Role.User },
			"trainer-1": { _id: "trainer-1", role: Role.Trainer },
			"trainer-2": { _id: "trainer-2", role: Role.Trainer },
			"admin-target": { _id: "admin-target", role: Role.Admin },
		};
		const clientsService = {
			findOne: vi.fn().mockImplementation(async (id: string) => clientsById[id] ?? null),
			addAvailableDays: vi.fn().mockResolvedValue({ _id: "user-a" }),
			updateAvailableDays: vi.fn().mockResolvedValue({ _id: "user-a" }),
			assignRoutineToClient: vi.fn().mockResolvedValue({ _id: "user-a" }),
			update: vi.fn().mockResolvedValue({ _id: "user-a" }),
		};

		// 1. AvailableDaysController
		const dailyDecrement = { manualDecrement: vi.fn().mockResolvedValue({ processed: 1 }) };
		const yearlyReset = { manualReset: vi.fn().mockResolvedValue({ processed: 1 }) };
		const availableDaysCtrl = new AvailableDaysController(
			dailyDecrement as never,
			yearlyReset as never,
			clientsService as never,
		);
		for (const target of ["admin-target", "trainer-2"]) {
			await expect(
				(availableDaysCtrl.addAvailableDays as any)(target, { daysToAdd: 5 }, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				(availableDaysCtrl.updateAvailableDays as any)(target, { availableDays: 5 }, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				(availableDaysCtrl.manualDecrementClient as any)(target, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				(availableDaysCtrl.manualPointsResetClient as any)(target, trainer),
			).rejects.toThrow(ForbiddenException);
		}
		await expect(
			(availableDaysCtrl.addAvailableDays as any)("user-a", { daysToAdd: 5 }, trainer),
		).resolves.toBeDefined();
		await expect(
			(availableDaysCtrl.addAvailableDays as any)("trainer-1", { daysToAdd: 5 }, trainer),
		).resolves.toBeDefined();
		await expect(
			(availableDaysCtrl.addAvailableDays as any)("admin-target", { daysToAdd: 5 }, admin),
		).resolves.toBeDefined();

		// 2. OnboardingController
		const onboardingService = {
			create: vi.fn().mockResolvedValue({}),
			update: vi.fn().mockResolvedValue({}),
			updateStep: vi.fn().mockResolvedValue({}),
			assignPlanBasedOnOnboarding: vi.fn().mockResolvedValue({}),
			remove: vi.fn().mockResolvedValue({}),
		};
		const onboardingCtrl = new OnboardingController(
			onboardingService as never,
			clientsService as never,
		);
		for (const target of ["admin-target", "trainer-2"]) {
			await expect(
				onboardingCtrl.create({ userId: target, step: 1 } as never, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				onboardingCtrl.update(target, {} as never, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				onboardingCtrl.updateStep1(target, {} as never, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				onboardingCtrl.updateStep2(target, {} as never, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				onboardingCtrl.updateStep3(target, {} as never, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				onboardingCtrl.assignPlan(target, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				(onboardingCtrl.remove as any)(target, trainer),
			).rejects.toThrow(ForbiddenException);
		}
		await expect(
			onboardingCtrl.updateStep1("user-a", {} as never, trainer),
		).resolves.toBeDefined();
		await expect(
			onboardingCtrl.updateStep1("trainer-1", {} as never, trainer),
		).resolves.toBeDefined();
		await expect(
			onboardingCtrl.updateStep1("admin-target", {} as never, admin),
		).resolves.toBeDefined();

		// 3. PlansController.assignPlanToUser
		const plansService = {
			findOne: vi.fn().mockResolvedValue({ _id: "plan-1", defaultRoutine: "r-1" }),
			assignPlanToClient: vi.fn().mockResolvedValue(true),
		};
		const plansCtrl = new PlansController(plansService as never, clientsService as never);
		for (const target of ["admin-target", "trainer-2"]) {
			await expect(
				(plansCtrl.assignPlanToUser as any)("plan-1", target, trainer),
			).rejects.toThrow(ForbiddenException);
		}
		await expect(
			(plansCtrl.assignPlanToUser as any)("plan-1", "user-a", trainer),
		).resolves.toBeDefined();
		await expect(
			(plansCtrl.assignPlanToUser as any)("plan-1", "admin-target", admin),
		).resolves.toBeDefined();

		// 4. RoutinesController (assign + per-client customization on routine and subroutine)
		const routinesService = {
			updateRoutine: vi.fn().mockResolvedValue({ _id: "r-1" }),
		};
		const subRoutinesService = {
			updateSubRoutine: vi.fn().mockResolvedValue({ _id: "sr-1" }),
		};
		const routinesCtrl = new RoutinesController(
			subRoutinesService as never,
			routinesService as never,
			clientsService as never,
		);
		for (const target of ["admin-target", "trainer-2"]) {
			await expect(
				(routinesCtrl.assignRoutineToClient as any)("r-1", target, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				(routinesCtrl.update as any)("r-1", {}, { clientId: target }, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				(routinesCtrl.updateSubRoutine as any)("sr-1", {}, target, trainer),
			).rejects.toThrow(ForbiddenException);
		}
		await expect(
			(routinesCtrl.assignRoutineToClient as any)("r-1", "user-a", trainer),
		).resolves.toBeDefined();
		await expect(
			(routinesCtrl.update as any)("r-1", {}, { clientId: "trainer-1" }, trainer),
		).resolves.toBeDefined();
		await expect(
			(routinesCtrl.update as any)("r-1", {}, { clientId: "admin-target" }, admin),
		).resolves.toBeDefined();

		// 5. SchedulesController (create, update, assignClient, deleteClient, deleteAll)
		const schedulesService = {
			createSchedule: vi.fn().mockResolvedValue({}),
			getSchedule: vi.fn().mockResolvedValue({ _id: "s-1", clients: ["admin-target"] }),
			updateSchedule: vi.fn().mockResolvedValue({}),
			assignClientToSchedule: vi.fn().mockResolvedValue({}),
			deleteClientFromSchedule: vi.fn().mockResolvedValue({}),
			deleteAllClientSchedules: vi.fn().mockResolvedValue({}),
		};
		const schedulesCtrl = new SchedulesController(
			schedulesService as never,
			clientsService as never,
		);
		for (const target of ["admin-target", "trainer-2"]) {
			await expect(
				(schedulesCtrl.create as any)({ clients: [target] }, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				schedulesCtrl.assignClientToSchedule("s-1", { clients: [target] }, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				schedulesCtrl.deleteClientFromSchedule("s-1", target, trainer),
			).rejects.toThrow(ForbiddenException);
			await expect(
				(schedulesCtrl.removeAllClientSchedules as any)(target, trainer),
			).rejects.toThrow(ForbiddenException);
		}
		// PATCH /schedules/:id: removing existing admin-target or adding trainer-2 is forbidden for Trainer
		await expect(
			(schedulesCtrl.update as any)("s-1", { clients: [] }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			(schedulesCtrl.update as any)(
				"s-1",
				{ clients: ["admin-target", "trainer-2"] },
				trainer,
			),
		).rejects.toThrow(ForbiddenException);
		// Keeping existing admin-target untouched while adding user-a succeeds
		await expect(
			(schedulesCtrl.update as any)(
				"s-1",
				{ clients: ["admin-target", "user-a"] },
				trainer,
			),
		).resolves.toBeDefined();
		await expect(
			schedulesCtrl.assignClientToSchedule("s-1", { clients: ["trainer-1"] }, trainer),
		).resolves.toBeDefined();
		await expect(
			schedulesCtrl.assignClientToSchedule("s-1", { clients: ["admin-target"] }, admin),
		).resolves.toBeDefined();

		// 6. RewardsController.realizarExchange
		const rewardsService = {
			performExchange: vi.fn().mockResolvedValue({ success: true, message: "ok" }),
		};
		const rewardsCtrl = new RewardsController(
			rewardsService as never,
			clientsService as never,
		);
		for (const target of ["admin-target", "trainer-2"]) {
			await expect(
				rewardsCtrl.realizarExchange({ rewardId: "rw-1", clientId: target }, trainer),
			).rejects.toThrow(ForbiddenException);
		}
		await expect(
			rewardsCtrl.realizarExchange({ rewardId: "rw-1", clientId: "user-a" }, trainer),
		).resolves.toMatchObject({ success: true });
		await expect(
			rewardsCtrl.realizarExchange({ rewardId: "rw-1", clientId: "trainer-1" }, trainer),
		).resolves.toMatchObject({ success: true });
		await expect(
			rewardsCtrl.realizarExchange({ rewardId: "rw-1", clientId: "admin-target" }, admin),
		).resolves.toMatchObject({ success: true });
	});

	it("A1: PATCH /onboarding/:userId rejects userId in body for all roles and other onboarding step DTOs reject userId", async () => {
		const pipe = new ValidationPipe({
			whitelist: true,
			forbidNonWhitelisted: true,
		});

		await expect(
			pipe.transform(
				{ userId: "admin-target", step: 2 },
				{ type: "body", metatype: UpdateOnboardingDto },
			),
		).rejects.toThrow(BadRequestException);

		await expect(
			pipe.transform(
				{ step: 2, completed: false },
				{ type: "body", metatype: UpdateOnboardingDto },
			),
		).resolves.toMatchObject({ step: 2, completed: false });

		await expect(
			pipe.transform(
				{
					userId: "admin-target",
					fullName: "Test User",
					address: "123 St",
					phone: "099123456",
					mutual: "Mutual",
					dateOfBirth: "1990-01-01",
					sex: "male",
					ci: "12345678",
				},
				{ type: "body", metatype: PersonalInfoDto },
			),
		).rejects.toThrow(BadRequestException);

		await expect(
			pipe.transform(
				{
					userId: "admin-target",
					bloodPressure: "120/80",
					history: {
						respiratory: "None",
						cardiac: "None",
						chirurgical: "None",
						injuries: "None",
					},
				},
				{ type: "body", metatype: HealthInfoDto },
			),
		).rejects.toThrow(BadRequestException);

		await expect(
			pipe.transform(
				{
					userId: "admin-target",
					trainingDays: 3,
					trainingType: "Strength",
				},
				{ type: "body", metatype: TrainingPreferencesDto },
			),
		).rejects.toThrow(BadRequestException);

		const onboardingService = {
			update: vi.fn().mockResolvedValue({ userId: "user-a", step: 2 }),
		};
		const clientsService = {
			findOne: vi.fn().mockImplementation(async (id: string) => ({
				_id: id,
				role: id === "admin-target" ? Role.Admin : Role.User,
			})),
		};
		const onboardingCtrl = new OnboardingController(
			onboardingService as never,
			clientsService as never,
		);

		for (const [targetId, actor] of [
			["user-a", userA],
			["user-a", trainer],
			["admin-target", admin],
		] as const) {
			await expect(
				onboardingCtrl.update(
					targetId,
					{ userId: "hijacked-id", step: 2 } as unknown as UpdateOnboardingDto,
					actor,
				),
			).rejects.toThrow(BadRequestException);
		}
		expect(onboardingService.update).not.toHaveBeenCalled();

		await expect(
			onboardingCtrl.update("user-a", { step: 2 }, userA),
		).resolves.toMatchObject({ userId: "user-a", step: 2 });
		expect(onboardingService.update).toHaveBeenCalledWith("user-a", { step: 2 });
	});

	it("A2: PATCH /schedules/:id rejects clients: null or non-arrays with 400 while preserving valid arrays and omitted clients", async () => {
		const pipe = new ValidationPipe({
			whitelist: true,
			forbidNonWhitelisted: true,
		});

		for (const invalidBody of [
			{ clients: null },
			{ clients: "507f1f77bcf86cd799439011" },
			{ clients: 123 },
			{ clients: {} },
		]) {
			await expect(
				pipe.transform(invalidBody, {
					type: "body",
					metatype: UpdateScheduleDto,
				}),
			).rejects.toThrow(BadRequestException);
		}

		for (const validBody of [
			{},
			{ maxCount: 15 },
			{ clients: [] },
			{ clients: ["507f1f77bcf86cd799439011"] },
		]) {
			await expect(
				pipe.transform(validBody, {
					type: "body",
					metatype: UpdateScheduleDto,
				}),
			).resolves.toBeDefined();
		}

		const clientsById: Record<string, { _id: string; role: string }> = {
			"user-a": { _id: "user-a", role: Role.User },
			"admin-target": { _id: "admin-target", role: Role.Admin },
		};
		const clientsService = {
			findOne: vi.fn().mockImplementation(async (id: string) => clientsById[id] ?? null),
		};
		const schedulesService = {
			getSchedule: vi
				.fn()
				.mockResolvedValue({ _id: "s-1", clients: ["admin-target"] }),
			updateSchedule: vi.fn().mockResolvedValue({ _id: "s-1" }),
		};
		const schedulesCtrl = new SchedulesController(
			schedulesService as never,
			clientsService as never,
		);

		for (const actor of [trainer, admin]) {
			await expect(
				schedulesCtrl.update(
					"s-1",
					{ clients: null } as unknown as UpdateScheduleDto,
					actor,
				),
			).rejects.toThrow(BadRequestException);
			await expect(
				schedulesCtrl.update(
					"s-1",
					{ clients: "not-an-array" } as unknown as UpdateScheduleDto,
					actor,
				),
			).rejects.toThrow(BadRequestException);
		}
		expect(schedulesService.updateSchedule).not.toHaveBeenCalled();

		// Omitted clients keeps working for Trainer without touching clients
		await expect(
			schedulesCtrl.update("s-1", { maxCount: 15 }, trainer),
		).resolves.toEqual({ _id: "s-1" });
		expect(schedulesService.updateSchedule).toHaveBeenCalledWith("s-1", {
			maxCount: 15,
		});

		// Empty array still enforces Trainer guard when removing an Admin
		await expect(
			schedulesCtrl.update("s-1", { clients: [] }, trainer),
		).rejects.toThrow(ForbiddenException);

		// Empty array succeeds for Trainer when removing only a User
		schedulesService.getSchedule.mockResolvedValueOnce({
			_id: "s-2",
			clients: ["user-a"],
		});
		await expect(
			schedulesCtrl.update("s-2", { clients: [] }, trainer),
		).resolves.toEqual({ _id: "s-1" });
	});

	it("PATCH /clients/:id role changes: Admin can switch other accounts between User and Trainer, nobody can change their own role, and invalid roles return 400", async () => {
		const pipe = new ValidationPipe({
			whitelist: true,
			forbidNonWhitelisted: true,
		});

		for (const invalidRole of ["SuperAdmin", "", null, 123]) {
			await expect(
				pipe.transform(
					{ role: invalidRole },
					{ type: "body", metatype: UpdateClientDto },
				),
			).rejects.toThrow(BadRequestException);
		}
		await expect(
			pipe.transform(
				{ role: EClientRole.TRAINER },
				{ type: "body", metatype: UpdateClientDto },
			),
		).resolves.toMatchObject({ role: EClientRole.TRAINER });
		await expect(
			pipe.transform({}, { type: "body", metatype: UpdateClientDto }),
		).resolves.toBeDefined();

		const clientsById: Record<string, { _id: string; role: string }> = {
			"user-a": { _id: "user-a", role: Role.User },
			"trainer-1": { _id: "trainer-1", role: Role.Trainer },
			"trainer-2": { _id: "trainer-2", role: Role.Trainer },
			"admin-1": { _id: "admin-1", role: Role.Admin },
		};
		const clientsService = {
			findOne: vi
				.fn()
				.mockImplementation(
					async (id: string) =>
						clientsById[id] ?? clientsById[id.toLowerCase()] ?? null,
				),
			update: vi.fn().mockImplementation(async (id: string, dto: Record<string, unknown>) => ({
				_id: id,
				...dto,
			})),
			toggleDisabled: vi.fn().mockResolvedValue({ disabled: true }),
			remove: vi.fn().mockResolvedValue({ deleted: true }),
		};
		const controller = new ClientsController(clientsService as never, {} as never);

		// Admin promotes User -> Trainer and demotes Trainer -> User
		await expect(
			controller.update("user-a", { role: EClientRole.TRAINER }, admin),
		).resolves.toMatchObject({ _id: "user-a", role: EClientRole.TRAINER });
		await expect(
			controller.update("trainer-2", { role: EClientRole.CLIENT }, admin),
		).resolves.toMatchObject({ _id: "trainer-2", role: EClientRole.CLIENT });

		// Admin CANNOT change their own role (403) — even with uppercase ObjectId casing — but unchanged Admin succeeds
		const hexAdmin = { _id: "507f1f77bcf86cd7994390aa", role: Role.Admin };
		clientsById["507f1f77bcf86cd7994390aa"] = {
			_id: "507f1f77bcf86cd7994390aa",
			role: Role.Admin,
		};
		await expect(
			controller.update("admin-1", { role: EClientRole.TRAINER }, admin),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update("admin-1", { role: EClientRole.CLIENT }, admin),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update(
				"507F1F77BCF86CD7994390AA",
				{ role: EClientRole.CLIENT },
				hexAdmin,
			),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update(
				"507F1F77BCF86CD7994390AA",
				{ role: EClientRole.ADMIN, userInfo: { name: "Admin Same Case" } },
				hexAdmin,
			),
		).resolves.toMatchObject({
			_id: "507F1F77BCF86CD7994390AA",
			role: EClientRole.ADMIN,
		});
		await expect(
			controller.update(
				"admin-1",
				{ role: EClientRole.ADMIN, userInfo: { name: "Admin Updated" } },
				admin,
			),
		).resolves.toMatchObject({ _id: "admin-1", role: EClientRole.ADMIN });

		// Trainer self-disable/delete blocked even when own id is sent in uppercase
		const hexTrainer = { _id: "507f1f77bcf86cd7994390bb", role: Role.Trainer };
		clientsById["507f1f77bcf86cd7994390bb"] = {
			_id: "507f1f77bcf86cd7994390bb",
			role: Role.Trainer,
		};
		await expect(
			controller.toggleDisabled("507F1F77BCF86CD7994390BB", true, hexTrainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.remove("507F1F77BCF86CD7994390BB", hexTrainer),
		).rejects.toThrow(ForbiddenException);

		// Trainer and User keep getting 403 for any role change
		await expect(
			controller.update("user-a", { role: EClientRole.TRAINER }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update("trainer-1", { role: EClientRole.CLIENT }, trainer),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.update("user-a", { role: EClientRole.TRAINER }, userA),
		).rejects.toThrow(ForbiddenException);

		// Direct controller call with unknown role value -> 400
		await expect(
			controller.update(
				"user-a",
				{ role: "SuperAdmin" as unknown as EClientRole },
				admin,
			),
		).rejects.toThrow(BadRequestException);
		await expect(
			controller.update(
				"user-a",
				{ role: null as unknown as EClientRole },
				admin,
			),
		).rejects.toThrow(BadRequestException);
	});

	it("Rejects uppercase/mixed-case IDs on allow checks (schedule assign, PATCH clients list, onboarding) and prevents Trainer from altering another Trainer entry via casing", async () => {
		const userIdLower = "507f1f77bcf86cd7994390cc";
		const userIdUpper = "507F1F77BCF86CD7994390CC";
		const trainer1Lower = "507f1f77bcf86cd7994390bb";
		const trainer1Upper = "507F1F77BCF86CD7994390BB";
		const trainer2Lower = "507f1f77bcf86cd7994390dd";
		const trainer2Upper = "507F1F77BCF86CD7994390DD";

		const hexUser = { _id: userIdLower, role: Role.User };
		const hexTrainer1 = { _id: trainer1Lower, role: Role.Trainer };

		const clientsById: Record<string, { _id: string; role: string }> = {
			[userIdLower]: { _id: userIdLower, role: Role.User },
			[trainer1Lower]: { _id: trainer1Lower, role: Role.Trainer },
			[trainer2Lower]: { _id: trainer2Lower, role: Role.Trainer },
		};
		const clientsService = {
			findOne: vi
				.fn()
				.mockImplementation(
					async (id: string) =>
						clientsById[id] ?? clientsById[id.toLowerCase()] ?? null,
				),
		};
		const schedulesService = {
			getSchedule: vi
				.fn()
				.mockResolvedValue({ _id: "s-1", clients: [trainer2Lower] }),
			updateSchedule: vi.fn().mockResolvedValue({ _id: "s-1" }),
			assignClientToSchedule: vi.fn().mockResolvedValue({ _id: "s-1" }),
		};
		const schedulesCtrl = new SchedulesController(
			schedulesService as never,
			clientsService as never,
		);

		// User enrolling with own id in uppercase -> 403 and nothing stored
		await expect(
			schedulesCtrl.assignClientToSchedule(
				"s-1",
				{ clients: [userIdUpper] },
				hexUser,
			),
		).rejects.toThrow(ForbiddenException);
		expect(schedulesService.assignClientToSchedule).not.toHaveBeenCalled();

		// Trainer enrolling own id in uppercase via assign or PATCH -> 403 and nothing stored
		await expect(
			schedulesCtrl.assignClientToSchedule(
				"s-1",
				{ clients: [trainer1Upper] },
				hexTrainer1,
			),
		).rejects.toThrow(ForbiddenException);
		await expect(
			schedulesCtrl.update(
				"s-1",
				{ clients: [trainer2Lower, trainer1Upper] },
				hexTrainer1,
			),
		).rejects.toThrow(ForbiddenException);

		// Trainer cannot rewrite or duplicate another trainer's entry through casing
		await expect(
			schedulesCtrl.update(
				"s-1",
				{ clients: [trainer2Upper] },
				hexTrainer1,
			),
		).rejects.toThrow(ForbiddenException);
		await expect(
			schedulesCtrl.update(
				"s-1",
				{ clients: [trainer2Lower, trainer2Upper] },
				hexTrainer1,
			),
		).rejects.toThrow(ForbiddenException);
		expect(schedulesService.updateSchedule).not.toHaveBeenCalled();
		expect(schedulesService.assignClientToSchedule).not.toHaveBeenCalled();

		// User creating onboarding with own id in uppercase -> 403 and nothing stored
		const onboardingService = { create: vi.fn().mockResolvedValue({}) };
		const onboardingCtrl = new OnboardingController(
			onboardingService as never,
			clientsService as never,
		);
		await expect(
			onboardingCtrl.create(
				{ userId: userIdUpper, step: 1 } as never,
				hexUser,
			),
		).rejects.toThrow(ForbiddenException);
		expect(onboardingService.create).not.toHaveBeenCalled();
	});
});
