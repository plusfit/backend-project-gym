import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../../src/context/clients/clients.service", () => ({
	ClientsService: class ClientsService {},
}));

import { DailyDecrementService } from "../../../../src/context/clients/services/daily-decrement.service";
import { EClientRole } from "../../../../src/context/shared/enums/clients-role.enum";

describe("DailyDecrementService", () => {
	let clientModel: {
		find: ReturnType<typeof vi.fn>;
		updateOne: ReturnType<typeof vi.fn>;
	};
	let clientsService: {
		toggleDisabled: ReturnType<typeof vi.fn>;
	};
	let service: DailyDecrementService;

	beforeEach(() => {
		clientModel = {
			find: vi.fn().mockResolvedValue([]),
			updateOne: vi.fn().mockResolvedValue({ modifiedCount: 1 }),
		};
		clientsService = {
			toggleDisabled: vi.fn().mockResolvedValue({}),
		};
		service = new DailyDecrementService(
			clientModel as never,
			clientsService as never,
		);
	});

	describe("decrementAvailableDays (cron path)", () => {
		it("excludes both Admin and Trainer roles in the query filter", async () => {
			await service.decrementAvailableDays();

			expect(clientModel.find).toHaveBeenCalledWith({
				disabled: { $ne: true },
				role: { $nin: [EClientRole.ADMIN, EClientRole.TRAINER] },
			});
		});

		it("decrements active User clients and auto-disables those more than 15 days overdue", async () => {
			clientModel.find.mockResolvedValue([
				{
					_id: "user-active",
					email: "active@plusfit.uy",
					role: EClientRole.CLIENT,
					availableDays: 5,
					userInfo: { name: "Active User" },
				},
				{
					_id: "user-overdue",
					email: "overdue@plusfit.uy",
					role: EClientRole.CLIENT,
					availableDays: -15,
					userInfo: { name: "Overdue User" },
				},
			]);

			await service.decrementAvailableDays();

			expect(clientModel.updateOne).toHaveBeenCalledTimes(1);
			expect(clientModel.updateOne).toHaveBeenCalledWith(
				{ _id: "user-active" },
				expect.objectContaining({
					$set: expect.objectContaining({ availableDays: 4 }),
				}),
			);
			expect(clientsService.toggleDisabled).toHaveBeenCalledTimes(1);
			expect(clientsService.toggleDisabled).toHaveBeenCalledWith(
				"user-overdue",
				true,
			);
		});
	});

	describe("manualDecrement", () => {
		it("excludes both Admin and Trainer roles when running for all clients", async () => {
			clientModel.find.mockResolvedValue([
				{
					_id: "user-1",
					email: "user1@plusfit.uy",
					role: EClientRole.CLIENT,
					availableDays: 1,
					userInfo: { name: "User One" },
				},
			]);

			const result = await service.manualDecrement();

			expect(clientModel.find).toHaveBeenCalledWith({
				disabled: { $ne: true },
				role: { $nin: [EClientRole.ADMIN, EClientRole.TRAINER] },
			});
			expect(result).toEqual({ processed: 1, expired: 1, autoDisabled: 0 });
		});

		it("excludes both Admin and Trainer roles when targeting a specific clientId", async () => {
			clientModel.find.mockResolvedValue([]);

			const result = await service.manualDecrement("trainer-1");

			expect(clientModel.find).toHaveBeenCalledWith({
				disabled: { $ne: true },
				role: { $nin: [EClientRole.ADMIN, EClientRole.TRAINER] },
				_id: "trainer-1",
			});
			expect(result).toEqual({ processed: 0, expired: 0, autoDisabled: 0 });
		});
	});
});
