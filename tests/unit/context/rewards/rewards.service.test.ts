import { BadRequestException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { Reward } from "../../../../src/context/rewards/entities/reward.entity";
import { RewardsService } from "../../../../src/context/rewards/rewards.service";

/**
 * The unit config runs with isolate: false, so loading the real ClientsService
 * would cache axios and break specs that vi.mock it. RewardsService only needs
 * the class as a DI token.
 */
vi.mock("../../../../src/context/clients/clients.service", () => ({
  ClientsService: class ClientsService {},
}));

const REWARD_ID = "507f1f77bcf86cd799439011";

const existingReward: Reward = {
  id: REWARD_ID,
  name: "Snack",
  description: "Snack proteico",
  pointsRequired: 50,
  disabled: false,
  totalExchanges: 1,
  createdAt: new Date(),
  updatedAt: new Date(),
};

describe("RewardsService - updateReward", () => {
  let rewardRepository: {
    findById: ReturnType<typeof vi.fn>;
    findByName: ReturnType<typeof vi.fn>;
    update: ReturnType<typeof vi.fn>;
  };
  let exchangeRepository: { countByRewardId: ReturnType<typeof vi.fn> };
  let service: RewardsService;

  beforeEach(() => {
    rewardRepository = {
      findById: vi.fn().mockResolvedValue(existingReward),
      findByName: vi.fn().mockResolvedValue(null),
      update: vi
        .fn()
        .mockImplementation(async (_id: string, data: Partial<Reward>) => ({
          ...existingReward,
          ...data,
        })),
    };
    exchangeRepository = { countByRewardId: vi.fn().mockResolvedValue(0) };
    service = new RewardsService(
      rewardRepository as any,
      exchangeRepository as any,
      {} as any,
    );
  });

  it("rejects renaming a reward that has exchanges and saves nothing", async () => {
    exchangeRepository.countByRewardId.mockResolvedValue(1);

    const result = service.updateReward(REWARD_ID, {
      name: "Botella",
      pointsRequired: 80,
    });

    await expect(result).rejects.toThrow(BadRequestException);
    await expect(result).rejects.toThrow(
      "No se puede cambiar el nombre del premio porque tiene canjes asociados. Deshabilítalo y crea un premio nuevo.",
    );
    expect(exchangeRepository.countByRewardId).toHaveBeenCalledWith(REWARD_ID);
    expect(rewardRepository.update).not.toHaveBeenCalled();
  });

  it("allows other edits on a reward with exchanges when the same name is resent", async () => {
    exchangeRepository.countByRewardId.mockResolvedValue(1);
    const changes = {
      name: "Snack",
      description: "Nueva descripción",
      pointsRequired: 80,
      disabled: true,
      imageUrl: "https://example.com/snack.png",
    };

    const reward = await service.updateReward(REWARD_ID, changes);

    expect(rewardRepository.update).toHaveBeenCalledWith(REWARD_ID, changes);
    expect(reward).toMatchObject(changes);
  });

  it("allows renaming a reward without exchanges", async () => {
    const reward = await service.updateReward(REWARD_ID, { name: "Botella" });

    expect(rewardRepository.update).toHaveBeenCalledWith(REWARD_ID, {
      name: "Botella",
    });
    expect(reward.name).toBe("Botella");
  });
});
