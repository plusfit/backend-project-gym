import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { OnboardingService } from "../../../../src/context/onboarding/onboarding.service";
import { setup } from "../notification-campaigns/in-memory-campaigns";

const NOW = new Date("2026-12-21T15:00:00.000Z");
const USER_ID = "64b0000000000000000000a1";

describe("Onboarding completion", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("adds the new client to today's first-time campaign with the onboarding name and phone", async () => {
    const { service: campaignsService, repository } = setup();
    const plan = { _id: "plan-1", name: "Plan" };
    const onboardingRepository = {
      findByUserId: vi.fn(async () => ({
        completed: true,
        data: {
          step1: { fullName: "ana perez", phone: "099 555 111", dateOfBirth: "1990-01-01" },
          step3: {},
        },
      })),
      update: vi.fn(),
    };
    const clientsService = {
      findOne: vi.fn(async () => ({ _id: USER_ID, email: "ana@mail.com", userInfo: {} })),
      updateUserInfo: vi.fn(),
      update: vi.fn(),
      assignPlanToClient: vi.fn(async () => ({ _id: USER_ID })),
    };
    const planRecommendationService = { recommendPlan: vi.fn(async () => plan) };
    const service = new OnboardingService(
      onboardingRepository as never,
      planRecommendationService as never,
      clientsService as never,
      campaignsService,
    );

    const result = await service.assignPlanBasedOnOnboarding(USER_ID);

    expect(result.plan).toEqual(plan);
    expect(repository.campaigns.map((c) => c.periodKey)).toEqual(["first_time:2026-12-21"]);
    expect(repository.recipients).toMatchObject([
      { clientId: USER_ID, name: "Ana Perez", phone: "+59899555111", status: "pending" },
    ]);
  });
});
