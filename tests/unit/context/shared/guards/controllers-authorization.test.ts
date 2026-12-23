import { ForbiddenException, Type } from "@nestjs/common";
import { GUARDS_METADATA } from "@nestjs/common/constants";
import { Reflector } from "@nestjs/core";
import { describe, expect, it, vi } from "vitest";

import { Role } from "../../../../../src/context/shared/constants/roles.constant";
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

describe("Controller role metadata matrix", () => {
	const adminOnlyRoutes: Array<[ControllerClass, string]> = [
		// Auth
		[AuthController, "generateInvitationCode"],
		[AuthController, "getCurrentInvitationCode"],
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
		[ClientsController, "getClientPassword"],
		[ClientsController, "create"],
		[ClientsController, "toggleDisabled"],
		[ClientsController, "remove"],
		// Config
		[ConfigController, "create"],
		[ConfigController, "getConfigs"],
		[ConfigController, "update"],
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
		// WhatsApp
		[WhatsAppController, "getStatus"],
		[WhatsAppController, "logout"],
		[WhatsAppController, "qrStream"],
		// Onboarding
		[OnboardingController, "findAll"],
		[OnboardingController, "remove"],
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
		// Schedules
		[SchedulesController, "create"],
		[SchedulesController, "findEnabledSchedules"],
		[SchedulesController, "update"],
		[SchedulesController, "remove"],
		[SchedulesController, "removeAllClientSchedules"],
		[SchedulesController, "populateSchedulesByConfig"],
		[SchedulesController, "updateScheduleConfig"],
		[SchedulesController, "toggleDayDisabled"],
		[SchedulesController, "getDisabledDays"],
		[SchedulesController, "toggleScheduleDisabled"],
	];

	const clientAndAdminRoutes: Array<[ControllerClass, string]> = [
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
		"protects %s.%s with RolesGuard and Role.Admin only",
		(controller, method) => {
			expect(hasRolesGuard(controller, method)).toBe(true);
			expect(getEffectiveRoles(controller, method)).toEqual([Role.Admin]);
		},
	);

	it.each(clientAndAdminRoutes)(
		"allows Admin and User on %s.%s with RolesGuard",
		(controller, method) => {
			expect(hasRolesGuard(controller, method)).toBe(true);
			const roles = getEffectiveRoles(controller, method);
			expect(roles).toBeDefined();
			expect([...(roles ?? [])].sort()).toEqual([Role.Admin, Role.User]);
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

describe("Controller ownership enforcement", () => {
	const userA = { _id: "user-a", role: Role.User };
	const admin = { _id: "admin-1", role: Role.Admin };

	it("ClientsController enforces ownership and blocks privileged fields for User", () => {
		const clientsService = {
			findOne: vi.fn().mockResolvedValue({ _id: "user-a" }),
			update: vi.fn().mockResolvedValue({ _id: "user-a" }),
			updateAvatar: vi.fn().mockResolvedValue({ _id: "user-a" }),
			validateClientPassword: vi.fn().mockResolvedValue(true),
		};
		const controller = new ClientsController(clientsService as never);

		expect(() => controller.findOne("user-b", userA)).toThrow(ForbiddenException);
		expect(() => controller.findOne("user-a", userA)).not.toThrow();
		expect(() => controller.findOne("user-b", admin)).not.toThrow();

		expect(() =>
			controller.update("user-b", { isOnboardingCompleted: true }, userA),
		).toThrow(ForbiddenException);
		expect(() =>
			controller.update("user-a", { role: "Admin" as never }, userA),
		).toThrow(ForbiddenException);
		expect(() =>
			controller.update("user-a", { availablePoints: 999 }, userA),
		).toThrow(ForbiddenException);
		expect(() =>
			controller.update("user-a", { isOnboardingCompleted: true }, userA),
		).not.toThrow();
		expect(() =>
			controller.update("user-b", { role: "Admin" as never }, admin),
		).not.toThrow();
	});

	it("AvailableDaysController enforces ownership on GET :clientId", async () => {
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
			controller.getClientAvailableDays("user-b", admin),
		).resolves.toEqual({ availableDays: 5 });
	});

	it("OnboardingController enforces ownership on create, findOne, update, steps, and assign-plan", () => {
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
		expect(() => controller.updateStep1("user-b", {} as never, admin)).not.toThrow();
	});

	it("SchedulesController enforces ownership on assignClient, deleteClient, and getUserScheduleDays", () => {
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
			controller.getUserScheduleDays("user-b", userA),
		).toThrow(ForbiddenException);
		expect(() =>
			controller.getUserScheduleDays("user-a", userA),
		).not.toThrow();
	});

	it("RewardsController enforces ownership on exchange and client exchanges", async () => {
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
			controller.getExchangesClient("user-b", userA),
		).rejects.toThrow(ForbiddenException);
		await expect(
			controller.getExchangesClient("user-a", userA),
		).resolves.toMatchObject({ success: true, data: [] });
	});

	it("PlansController enforces ownership on GET user/:userId", () => {
		const plansService = { findByUserId: vi.fn() };
		const controller = new PlansController(plansService as never, {} as never);

		expect(() => controller.findByUserId("user-b", userA)).toThrow(
			ForbiddenException,
		);
		expect(() => controller.findByUserId("user-a", userA)).not.toThrow();
		expect(() => controller.findByUserId("user-b", admin)).not.toThrow();
	});
});
