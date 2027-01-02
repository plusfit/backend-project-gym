import { ServiceUnavailableException } from "@nestjs/common";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Use Vitest's standard automock for axios (matching notification specs)
 * so module caching under `isolate: false` shares the same mock binding.
 */
vi.mock("axios");
vi.mock("firebase-admin", () => ({
	default: {
		auth: vi.fn().mockReturnValue({
			verifyIdToken: vi.fn(),
			getUserByEmail: vi.fn(),
			deleteUser: vi.fn(),
		}),
	},
}));

import { AuthService } from "../../../../src/context/auth/auth.service";
import { MongoAuthRepository } from "../../../../src/context/auth/repositories/mongo-auth.repository";
import { ClientsService } from "../../../../src/context/clients/clients.service";
import { MongoClientsRepository } from "../../../../src/context/clients/repositories/mongo-clients.repository";
import { Client, ClientSchema } from "../../../../src/context/clients/schemas/client.schema";
import { PlansService } from "../../../../src/context/plans/plans.service";

const ACCESS_SECRET = "test-access-secret";
const REFRESH_SECRET = "test-refresh-secret";

function buildRawClient(overrides: Record<string, unknown> = {}) {
	return {
		_id: "507f1f77bcf86cd799439011",
		email: "admin@plusfit.uy",
		role: "Admin",
		disabled: false,
		availableDays: 30,
		refreshToken: "leaked-admin-refresh-token",
		password: "$2b$10$hashedpassword",
		plainPassword: "plain-secret-password",
		userInfo: {
			name: "Admin User",
			CI: "12345678",
			phone: "099123456",
			password: "legacy-userinfo-password",
			avatarUrl: "https://example.com/avatar.png",
		},
		...overrides,
	};
}

describe("Item 1: Client schema and response sanitization", () => {
	describe("ClientSchema defaults and serialization", () => {
		it("marks refreshToken and userInfo.password as select: false", () => {
			const refreshTokenPath = ClientSchema.path("refreshToken") as unknown as {
				options: { select?: boolean };
			};
			const userInfoPath = ClientSchema.path("userInfo") as unknown as {
				schema: mongoose.Schema;
			};
			const userInfoPasswordPath = userInfoPath.schema.path("password") as unknown as {
				options: { select?: boolean };
			};

			expect(refreshTokenPath.options.select).toBe(false);
			expect(userInfoPasswordPath.options.select).toBe(false);
		});

		it("strips refreshToken, password, plainPassword, and userInfo.password in toJSON and toObject (even on create/save docs)", () => {
			const TestClientModel =
				mongoose.models.SanitizationTestClient ||
				mongoose.model("SanitizationTestClient", ClientSchema);

			const doc = new TestClientModel(buildRawClient());

			const json = doc.toJSON() as Record<string, any>;
			expect(json.refreshToken).toBeUndefined();
			expect(json.password).toBeUndefined();
			expect(json.plainPassword).toBeUndefined();
			expect(json.userInfo?.password).toBeUndefined();
			expect(json.userInfo?.name).toBe("Admin User");
			expect(json.email).toBe("admin@plusfit.uy");

			const obj = doc.toObject() as Record<string, any>;
			expect(obj.refreshToken).toBeUndefined();
			expect(obj.password).toBeUndefined();
			expect(obj.plainPassword).toBeUndefined();
			expect(obj.userInfo?.password).toBeUndefined();
			expect(obj.userInfo?.name).toBe("Admin User");
		});
	});

	describe("ClientsService responses strip sensitive fields", () => {
		let clientRepository: Record<string, ReturnType<typeof vi.fn>>;
		let schedulesService: Record<string, ReturnType<typeof vi.fn>>;
		let plansService: Record<string, ReturnType<typeof vi.fn>>;
		let notificationsService: Record<string, ReturnType<typeof vi.fn>>;
		let service: ClientsService;

		beforeEach(() => {
			const rawClient = buildRawClient();
			clientRepository = {
				getClients: vi.fn().mockResolvedValue([rawClient]),
				countClients: vi.fn().mockResolvedValue(1),
				getClientById: vi.fn().mockResolvedValue({
					...rawClient,
					toObject: () => ({ ...rawClient, userInfo: { ...rawClient.userInfo } }),
				}),
				createClient: vi.fn().mockResolvedValue(rawClient),
				updateClient: vi.fn().mockResolvedValue(rawClient),
				findClientsByPlanId: vi.fn().mockResolvedValue([rawClient]),
				assignRoutineToClient: vi.fn().mockResolvedValue(rawClient),
				assignPlanToClient: vi.fn().mockResolvedValue(rawClient),
				getRoutineById: vi.fn().mockResolvedValue({ subRoutines: [] }),
				getClientWithPassword: vi.fn().mockResolvedValue(rawClient),
				findById: vi.fn().mockResolvedValue(rawClient),
			};
			schedulesService = {
				getSchedulesByUserId: vi.fn().mockResolvedValue([]),
				getAllSchedules: vi.fn().mockResolvedValue([]),
			};
			plansService = {
				findOne: vi.fn().mockResolvedValue({ days: 5 }),
			};
			notificationsService = {
				removeByClientId: vi.fn(),
			};
			service = new ClientsService(
				clientRepository as never,
				plansService as never,
				schedulesService as never,
				notificationsService as never,
			);
		});

		function expectSanitized(client: unknown) {
			expect(client).toBeDefined();
			expect(typeof client).toBe("object");
			const record = client as {
				refreshToken?: unknown;
				password?: unknown;
				plainPassword?: unknown;
				userInfo?: { password?: unknown; name?: unknown };
			};
			expect(record.refreshToken).toBeUndefined();
			expect(record.password).toBeUndefined();
			expect(record.plainPassword).toBeUndefined();
			expect(record.userInfo?.password).toBeUndefined();
			expect(record.userInfo?.name).toBe("Admin User");
		}

		it("GET /clients (findAll) strips refreshToken and userInfo.password from listing", async () => {
			const result = await service.findAll(1, 10, {});
			expect(result.data).toHaveLength(1);
			expectSanitized(result.data[0]);
		});

		it("GET /clients?role=Trainer filters only by role (plus search) without silently adding disabled or plan filters", async () => {
			await service.findAll(1, 10, { role: "Trainer" as never });
			expect(clientRepository.getClients).toHaveBeenLastCalledWith(0, 10, {
				role: "Trainer",
			});

			await service.findAll(2, 5, { role: "Trainer" as never, name: "Ana" });
			expect(clientRepository.getClients).toHaveBeenLastCalledWith(5, 5, {
				role: "Trainer",
				$or: [{ "userInfo.name": { $regex: "Ana", $options: "i" } }],
			});
		});

		it("POST /clients/list (getListClients) strips sensitive fields", async () => {
			const result = await service.getListClients(["507f1f77bcf86cd799439011"]);
			expect(result).toHaveLength(1);
			expectSanitized(result[0]);
		});

		it("GET /clients/:id (findOne) strips sensitive fields", async () => {
			const result = await service.findOne("507f1f77bcf86cd799439011");
			expectSanitized(result as Record<string, any>);
		});

		it("POST /clients/create (create) strips sensitive fields from create result", async () => {
			const result = await service.create({
				email: "new@plusfit.uy",
				password: "secret-password",
			});
			expectSanitized(result as Record<string, any>);
		});

		it("PATCH /clients/:id (update) strips sensitive fields", async () => {
			const result = await service.update("507f1f77bcf86cd799439011", {
				userInfo: { name: "Updated Name" },
			});
			expectSanitized(result as Record<string, any>);
		});

		it("PATCH /clients/:id/avatar (updateAvatar) sends only avatarUrl update and strips sensitive fields", async () => {
			const result = await service.updateAvatar(
				"507f1f77bcf86cd799439011",
				"https://example.com/new.png",
			);
			expect(clientRepository.updateClient).toHaveBeenCalledWith(
				"507f1f77bcf86cd799439011",
				{ userInfo: { avatarUrl: "https://example.com/new.png" } },
			);
			expectSanitized(result as Record<string, any>);
		});

		it("PATCH /clients/:id/disabled (toggleDisabled) strips sensitive fields", async () => {
			const result = await service.toggleDisabled("507f1f77bcf86cd799439011", false);
			expectSanitized(result as Record<string, any>);
		});

		it("GET /plans/clients/:planId (findClientsByPlanId) strips sensitive fields", async () => {
			const result = await service.findClientsByPlanId("plan-1");
			expect(result).toHaveLength(1);
			expectSanitized(result[0]);
		});

		it("POST /routines/assign/:id (assignRoutineToClient) strips sensitive fields", async () => {
			const result = await service.assignRoutineToClient(
				"507f1f77bcf86cd799439011",
				"routine-1",
			);
			expectSanitized(result as Record<string, any>);
		});

		it("assignPlanToClient, addAvailableDays, and updateAvailableDays strip sensitive fields", async () => {
			expectSanitized(
				(await service.assignPlanToClient("507f1f77bcf86cd799439011", {} as never)) as Record<
					string,
					any
				>,
			);
			expectSanitized(
				(await service.addAvailableDays("507f1f77bcf86cd799439011", 30)) as unknown as Record<
					string,
					any
				>,
			);
			expectSanitized(
				(await service.updateAvailableDays(
					"507f1f77bcf86cd799439011",
					15,
				)) as unknown as Record<string, any>,
			);
		});

		it("keeps getClientPlainPassword fallback to userInfo.password working", async () => {
			clientRepository.getClientWithPassword.mockResolvedValue({
				_id: "507f1f77bcf86cd799439011",
				plainPassword: undefined,
				userInfo: { password: "legacy-fallback-password" },
			});

			const plain = await service.getClientPlainPassword("507f1f77bcf86cd799439011");
			expect(plain).toBe("legacy-fallback-password");
		});
	});

	describe("Repositories: explicit selects and non-destructive partial userInfo updates", () => {
		it("MongoClientsRepository.getClientWithPassword explicitly selects +userInfo.password alongside +password +plainPassword", async () => {
			const exec = vi.fn().mockResolvedValue(buildRawClient());
			const select = vi.fn().mockReturnValue({ exec });
			const findById = vi.fn().mockReturnValue({ select });
			const repo = new MongoClientsRepository({ findById } as never, {} as never);

			await repo.getClientWithPassword("507f1f77bcf86cd799439011");

			expect(findById).toHaveBeenCalledWith("507f1f77bcf86cd799439011");
			const selectedFields = select.mock.calls[0][0] as string;
			expect(selectedFields).toContain("+password");
			expect(selectedFields).toContain("+plainPassword");
			expect(selectedFields).toContain("+userInfo.password");
		});

		it("MongoClientsRepository.updateClient flattens partial userInfo to dot-notation $set, safely initializes userInfo: null, and retries on code 28 race", async () => {
			const updateOneExec = vi.fn().mockResolvedValue({ modifiedCount: 1 });
			const updateOne = vi.fn().mockReturnValue({ exec: updateOneExec });
			const findExec = vi.fn().mockResolvedValue(buildRawClient());
			const findByIdAndUpdate = vi.fn().mockReturnValue({ exec: findExec });
			const repo = new MongoClientsRepository(
				{ findByIdAndUpdate, updateOne } as never,
				{} as never,
			);

			await repo.updateClient("507f1f77bcf86cd799439011", {
				isOnboardingCompleted: true,
				userInfo: { name: "Juan", phone: "099111222" },
			} as unknown as Client);

			expect(updateOne).toHaveBeenCalledWith(
				{ _id: "507f1f77bcf86cd799439011", userInfo: { $type: "null" } },
				{ $set: { userInfo: {} } },
			);
			expect(findByIdAndUpdate).toHaveBeenCalledWith(
				"507f1f77bcf86cd799439011",
				{
					$set: {
						isOnboardingCompleted: true,
						"userInfo.name": "Juan",
						"userInfo.phone": "099111222",
					},
				},
				{ new: true },
			);

			// Concurrent race: another writer sets userInfo: null between updateOne and findByIdAndUpdate -> code 28 retry
			updateOne.mockClear();
			findExec
				.mockRejectedValueOnce(Object.assign(new Error("Cannot create field"), { code: 28 }))
				.mockResolvedValueOnce(buildRawClient());

			await repo.updateClient("507f1f77bcf86cd799439011", {
				userInfo: { name: "Retry" },
			} as unknown as Client);

			expect(updateOne).toHaveBeenCalledTimes(2);
			expect(findExec).toHaveBeenCalledTimes(3);

			// Explicit userInfo: null does NOT trigger null-to-object normalization
			updateOne.mockClear();
			findByIdAndUpdate.mockClear();
			await repo.updateClient("507f1f77bcf86cd799439011", {
				userInfo: null,
			} as unknown as Client);

			expect(updateOne).not.toHaveBeenCalled();
			expect(findByIdAndUpdate).toHaveBeenCalledWith(
				"507f1f77bcf86cd799439011",
				{ $set: { userInfo: null } },
				{ new: true },
			);
		});

		it("MongoAuthRepository.getRefreshToken explicitly selects +refreshToken", async () => {
			const exec = vi.fn().mockResolvedValue({ refreshToken: "stored-refresh-token" });
			const select = vi.fn().mockReturnValue({ exec });
			const findById = vi.fn().mockReturnValue({ select });
			const repo = new MongoAuthRepository({ findById } as never);

			const token = await repo.getRefreshToken("507f1f77bcf86cd799439011");

			expect(select).toHaveBeenCalledWith("+refreshToken");
			expect(token).toBe("stored-refresh-token");
		});

		it("MongoAuthRepository.getRefreshSession selects +refreshToken and role, returning null when account does not exist", async () => {
			const exec = vi
				.fn()
				.mockResolvedValueOnce({ refreshToken: "stored-refresh-token", role: "Trainer" })
				.mockResolvedValueOnce(null);
			const select = vi.fn().mockReturnValue({ exec });
			const findById = vi.fn().mockReturnValue({ select });
			const repo = new MongoAuthRepository({ findById } as never);

			const session = await repo.getRefreshSession("507f1f77bcf86cd799439011");
			expect(select).toHaveBeenCalledWith("+refreshToken role");
			expect(session).toEqual({
				refreshToken: "stored-refresh-token",
				role: "Trainer",
			});

			const missing = await repo.getRefreshSession("507f1f77bcf86cd799439099");
			expect(missing).toBeNull();
		});

		it("MongoAuthRepository.updateUserInfo normalizes userInfo: null before dot-notation $set", async () => {
			const updateOneExec = vi.fn().mockResolvedValue({ modifiedCount: 1 });
			const updateOne = vi.fn().mockReturnValue({ exec: updateOneExec });
			const exec = vi.fn().mockResolvedValue(buildRawClient());
			const findByIdAndUpdate = vi.fn().mockReturnValue({ exec });
			const repo = new MongoAuthRepository({ findByIdAndUpdate, updateOne } as never);

			await repo.updateUserInfo("507f1f77bcf86cd799439011", {
				name: "Google User",
				avatarUrl: "https://example.com/g.png",
			});

			expect(updateOne).toHaveBeenCalledWith(
				{ _id: "507f1f77bcf86cd799439011", userInfo: { $type: "null" } },
				{ $set: { userInfo: {} } },
			);
			expect(findByIdAndUpdate).toHaveBeenCalledWith(
				"507f1f77bcf86cd799439011",
				{
					$set: {
						"userInfo.name": "Google User",
						"userInfo.avatarUrl": "https://example.com/g.png",
					},
				},
				{ new: true },
			);
		});
	});

	describe("AuthService: register strips secrets while login, googleLogin, and refreshToken continue issuing tokens", () => {
		let authRepository: Record<string, ReturnType<typeof vi.fn>>;
		let onboardingService: Record<string, ReturnType<typeof vi.fn>>;
		let configService: { get: ReturnType<typeof vi.fn> };
		let clientsService: Record<string, ReturnType<typeof vi.fn>>;
		let invitationCodeModel: Record<string, ReturnType<typeof vi.fn>>;
		let authService: AuthService;

		beforeEach(() => {
			authRepository = {
				register: vi.fn().mockResolvedValue(buildRawClient()),
				login: vi.fn().mockResolvedValue({ _doc: buildRawClient() }),
				saveRefreshToken: vi.fn().mockResolvedValue(undefined),
				getRefreshToken: vi.fn(),
				getRefreshSession: vi.fn(),
				updateUserInfo: vi.fn().mockResolvedValue(buildRawClient()),
				updatePlainPassword: vi.fn().mockResolvedValue(undefined),
			};
			onboardingService = {
				findByUserId: vi.fn().mockResolvedValue({ completed: true }),
				create: vi.fn().mockResolvedValue({}),
			};
			configService = {
				get: vi.fn().mockImplementation((key: string) => {
					const map: Record<string, string> = {
						JWT_ACCESS_SECRET: ACCESS_SECRET,
						JWT_ACCESS_EXPIRES_IN: "1h",
						JWT_REFRESH_SECRET: REFRESH_SECRET,
						JWT_REFRESH_EXPIRES_IN: "7d",
					};
					return map[key];
				}),
			};
			clientsService = {
				getClientPlainPassword: vi.fn().mockResolvedValue("secret"),
			};
			invitationCodeModel = {
				findOne: vi.fn().mockResolvedValue({
					code: "INV123",
					isUsed: false,
					save: vi.fn().mockResolvedValue(undefined),
				}),
			};
			authService = new AuthService(
				authRepository as never,
				onboardingService as never,
				configService as never,
				clientsService as never,
				invitationCodeModel as never,
			);
		});

		it("register strips password, plainPassword, refreshToken, and userInfo.password from the returned client", async () => {
			const registered = (await authService.register({
				email: "new@plusfit.uy",
				password: "secret",
				invitationCode: "INV123",
			} as never)) as Record<string, any>;

			expect(registered.password).toBeUndefined();
			expect(registered.plainPassword).toBeUndefined();
			expect(registered.refreshToken).toBeUndefined();
			expect(registered.userInfo?.password).toBeUndefined();
			expect(registered.email).toBe("admin@plusfit.uy");
		});

		it("login and refreshToken continue working and returning issued accessToken and refreshToken", async () => {
			vi.spyOn(authService, "getEmailFromJWTFirebase").mockResolvedValue(
				"admin@plusfit.uy",
			);

			const loginResult = await authService.login({
				token: "firebase-id-token",
				password: "secret",
			} as never);

			expect(loginResult.accessToken).toBeTypeOf("string");
			expect(loginResult.refreshToken).toBeTypeOf("string");
			const decodedAccess = jwt.verify(
				loginResult.accessToken,
				ACCESS_SECRET,
			) as Record<string, any>;
			expect(decodedAccess.role).toBe("Admin");
			expect(authRepository.saveRefreshToken).toHaveBeenCalledWith(
				"507f1f77bcf86cd799439011",
				loginResult.refreshToken,
			);

			authRepository.getRefreshSession.mockResolvedValue({
				refreshToken: loginResult.refreshToken,
				role: "Admin",
			});

			const refreshed = (await authService.refreshToken({
				refreshToken: loginResult.refreshToken,
			})) as { accessToken: string; refreshToken: string };

			expect(refreshed.accessToken).toBeTypeOf("string");
			expect(refreshed.refreshToken).toBeTypeOf("string");
			const decodedRefreshed = jwt.verify(
				refreshed.accessToken,
				ACCESS_SECRET,
			) as Record<string, any>;
			expect(decodedRefreshed.role).toBe("Admin");
		});

		it("refreshToken re-reads the current role from the database for both issued tokens, keeps other claims unchanged, and rejects deleted accounts with success:false", async () => {
			const oldUserRefresh = jwt.sign(
				{
					_id: "507f1f77bcf86cd799439011",
					email: "client@plusfit.uy",
					role: "User",
					isOnboardingCompleted: true,
					userInfo: { name: "Ana Perez" },
				},
				REFRESH_SECRET,
				{ expiresIn: "1h" },
			);

			// Promoted User -> Trainer in DB
			authRepository.getRefreshSession.mockResolvedValueOnce({
				refreshToken: oldUserRefresh,
				role: "Trainer",
			});
			const promoted = (await authService.refreshToken({
				refreshToken: oldUserRefresh,
			})) as { accessToken: string; refreshToken: string };

			const promotedAccess = jwt.verify(
				promoted.accessToken,
				ACCESS_SECRET,
			) as Record<string, any>;
			const promotedRefresh = jwt.verify(
				promoted.refreshToken,
				REFRESH_SECRET,
			) as Record<string, any>;
			expect(promotedAccess.role).toBe("Trainer");
			expect(promotedRefresh.role).toBe("Trainer");
			expect(promotedAccess.email).toBe("client@plusfit.uy");
			expect(promotedAccess.isOnboardingCompleted).toBe(true);
			expect(promotedAccess.userInfo).toEqual({ name: "Ana Perez" });

			// Demoted Trainer -> User in DB
			authRepository.getRefreshSession.mockResolvedValueOnce({
				refreshToken: promoted.refreshToken,
				role: "User",
			});
			const demoted = (await authService.refreshToken({
				refreshToken: promoted.refreshToken,
			})) as { accessToken: string; refreshToken: string };

			const demotedAccess = jwt.verify(
				demoted.accessToken,
				ACCESS_SECRET,
			) as Record<string, any>;
			const demotedRefresh = jwt.verify(
				demoted.refreshToken,
				REFRESH_SECRET,
			) as Record<string, any>;
			expect(demotedAccess.role).toBe("User");
			expect(demotedRefresh.role).toBe("User");
			expect(demotedAccess.email).toBe("client@plusfit.uy");

			// Account deleted -> 201 rejected shape { success: false, error }
			authRepository.getRefreshSession.mockResolvedValueOnce(null);
			expect(
				await authService.refreshToken({ refreshToken: demoted.refreshToken }),
			).toEqual({ success: false, error: "Token de actualización inválido" });
		});

		it("refreshToken returns 503 ServiceUnavailableException on database/infrastructure failure while keeping 201 error shape for invalid/expired/mismatched tokens", async () => {
			const validRefresh = jwt.sign(
				{ _id: "507f1f77bcf86cd799439011", role: "Admin" },
				REFRESH_SECRET,
				{ expiresIn: "1h" },
			);
			const expiredRefresh = jwt.sign(
				{ _id: "507f1f77bcf86cd799439011", role: "Admin" },
				REFRESH_SECRET,
				{ expiresIn: -10 },
			);

			// Invalid / expired / mismatched tokens keep exact { success: false, error } shape
			expect(
				await authService.refreshToken({ refreshToken: "garbage" }),
			).toMatchObject({ success: false, error: expect.any(String) });

			expect(
				await authService.refreshToken({ refreshToken: expiredRefresh }),
			).toMatchObject({ success: false, error: expect.stringMatching(/expired/i) });

			authRepository.getRefreshSession.mockResolvedValueOnce({
				refreshToken: "different-stored-token",
				role: "Admin",
			});
			expect(
				await authService.refreshToken({ refreshToken: validRefresh }),
			).toEqual({ success: false, error: "Token de actualización inválido" });

			// DB disconnected / timeout during getRefreshSession -> 503 ServiceUnavailableException
			authRepository.getRefreshSession.mockRejectedValueOnce(
				new Error("Client must be connected before running operations"),
			);
			await expect(
				authService.refreshToken({ refreshToken: validRefresh }),
			).rejects.toBeInstanceOf(ServiceUnavailableException);

			// DB error during saveRefreshToken -> 503 ServiceUnavailableException
			authRepository.getRefreshSession.mockResolvedValueOnce({
				refreshToken: validRefresh,
				role: "Admin",
			});
			authRepository.saveRefreshToken.mockRejectedValueOnce(
				new Error("connection timed out"),
			);
			await expect(
				authService.refreshToken({ refreshToken: validRefresh }),
			).rejects.toBeInstanceOf(ServiceUnavailableException);
		});

		it("googleLogin continues returning issued tokens, includes the new name in the JWT when userInfo lacks a name (including Mongoose subdocument), and only passes updated userInfo fields", async () => {
			const mongooseLikeUserInfo = {
				toObject: () => ({ CI: "12345678", phone: "099" }),
			};
			authRepository.login.mockResolvedValue({
				_doc: buildRawClient({
					userInfo: mongooseLikeUserInfo,
				}),
			});
			vi.spyOn(authService, "verifyGoogleToken").mockResolvedValue(
				"admin@plusfit.uy",
			);

			const result = await authService.googleLogin({
				idToken: "google-id-token",
				name: "ana perez",
				avatarUrl: "https://example.com/a.png",
			} as never);

			expect(result.accessToken).toBeTypeOf("string");
			expect(result.refreshToken).toBeTypeOf("string");
			const decoded = jwt.verify(
				result.accessToken,
				ACCESS_SECRET,
			) as Record<string, any>;
			expect(decoded.userInfo?.name).toBe("Ana Perez");
			expect(decoded.userInfo?.avatarUrl).toBe("https://example.com/a.png");
			expect(decoded.userInfo?.phone).toBe("099");
			expect(authRepository.updateUserInfo).toHaveBeenCalledWith(
				"507f1f77bcf86cd799439011",
				{
					name: "Ana Perez",
					avatarUrl: "https://example.com/a.png",
				},
			);
		});
	});

	describe("PlansService compatibility with sanitized clients", () => {
		it("findAssignableClientsBasedOnPlan works when ClientsService.findAll returns sanitized plain objects", async () => {
			const clientsService = {
				findAll: vi.fn().mockResolvedValue({
					data: [
						{
							_id: "client-1",
							role: "User",
							disabled: false,
							email: "user@plusfit.uy",
							planId: "plan-1",
							userInfo: { name: "User One", CI: "11111111" },
						},
					],
					total: 1,
				}),
			};
			const plansRepository = {
				getPlans: vi.fn().mockResolvedValue([{ _id: "plan-1", days: 3 }]),
			};
			const scheduleRepository = {
				findById: vi.fn().mockResolvedValue({ _doc: { clients: [] } }),
				getSchedules: vi.fn().mockResolvedValue([]),
			};

			const plansService = new PlansService(
				clientsService as never,
				plansRepository as never,
				scheduleRepository as never,
			);

			const result = await plansService.findAssignableClientsBasedOnPlan(
				1,
				10,
				undefined,
				undefined,
				undefined,
				"hour-1",
			);

			expect(result.total).toBe(1);
			expect(result.data).toEqual([
				{
					_id: "client-1",
					name: "User One",
					CI: "11111111",
					email: "user@plusfit.uy",
				},
			]);
		});
	});
});
