import { BadRequestException, NotFoundException } from "@nestjs/common";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { CreateFeedbackDto } from "../../../../src/context/feedback/dto/create-feedback.dto";
import { Feedback } from "../../../../src/context/feedback/entities/feedback.entity";
import {
  ANONYMOUS_CLIENT_NAME,
  FeedbackService,
} from "../../../../src/context/feedback/feedback.service";
import { FeedbackCategory } from "../../../../src/context/shared/enums/feedback-category.enum";
import { FeedbackStatus } from "../../../../src/context/shared/enums/feedback-status.enum";

/**
 * The real ClientsService drags in the whole clients module graph (axios,
 * firebase, mongoose models). The unit config runs with isolate: false, so
 * loading it here would cache the real axios and break specs that vi.mock it.
 * FeedbackService only needs the class as a DI token, so a stub is enough.
 */
vi.mock("../../../../src/context/clients/clients.service", () => ({
  ClientsService: class ClientsService {},
}));

const CLIENT_ID = "507f1f77bcf86cd799439012";

function buildFeedback(overrides: Partial<Feedback> = {}): Feedback {
  return {
    id: "507f1f77bcf86cd799439099",
    clientId: CLIENT_ID,
    clientName: "Juan Pérez",
    category: FeedbackCategory.FACILITIES,
    rating: 4,
    comment: "Todo bien",
    anonymous: false,
    status: FeedbackStatus.NEW,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  };
}

describe("FeedbackService", () => {
  let repository: {
    create: ReturnType<typeof vi.fn>;
    findAll: ReturnType<typeof vi.fn>;
    findById: ReturnType<typeof vi.fn>;
    updateStatus: ReturnType<typeof vi.fn>;
    countByClientSince: ReturnType<typeof vi.fn>;
  };
  let clientsService: { findOne: ReturnType<typeof vi.fn> };
  let service: FeedbackService;

  beforeEach(() => {
    repository = {
      create: vi.fn().mockImplementation(async (data: Partial<Feedback>) => buildFeedback(data)),
      findAll: vi.fn(),
      findById: vi.fn(),
      updateStatus: vi.fn(),
      countByClientSince: vi.fn().mockResolvedValue(0),
    };
    clientsService = {
      findOne: vi.fn().mockResolvedValue({
        _id: CLIENT_ID,
        email: "juan@example.com",
        userInfo: { name: "Juan Pérez" },
      }),
    };
    service = new FeedbackService(repository as never, clientsService as never);
  });

  describe("create", () => {
    it("creates a feedback with rating and the client's name", async () => {
      const dto: CreateFeedbackDto = {
        category: FeedbackCategory.CLEANING,
        rating: 5,
        comment: "  Impecable  ",
      };

      const result = await service.create(CLIENT_ID, dto);

      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          clientId: CLIENT_ID,
          clientName: "Juan Pérez",
          category: FeedbackCategory.CLEANING,
          rating: 5,
          comment: "Impecable",
          anonymous: false,
          status: FeedbackStatus.NEW,
        }),
      );
      expect(result.rating).toBe(5);
    });

    it("creates an 'other' feedback without rating even if one was sent", async () => {
      const dto: CreateFeedbackDto = {
        category: FeedbackCategory.OTHER,
        rating: 3,
        comment: "Estaría bueno tener más horarios de yoga",
      };

      await service.create(CLIENT_ID, dto);

      const saved = repository.create.mock.calls[0][0] as Partial<Feedback>;
      expect(saved.category).toBe(FeedbackCategory.OTHER);
      expect(saved.rating).toBeUndefined();
      expect(saved.comment).toBe("Estaría bueno tener más horarios de yoga");
    });

    it("rejects the 4th feedback of the day", async () => {
      repository.countByClientSince.mockResolvedValue(3);

      const promise = service.create(CLIENT_ID, {
        category: FeedbackCategory.ROUTINE,
        rating: 2,
      });

      await expect(promise).rejects.toBeInstanceOf(BadRequestException);
      await expect(promise).rejects.toThrow(
        "Llegaste al límite de 3 sugerencias por día. Probá de nuevo mañana.",
      );
      expect(repository.create).not.toHaveBeenCalled();

      const since = repository.countByClientSince.mock.calls[0][1] as Date;
      expect(since.getHours()).toBe(0);
      expect(since.getMinutes()).toBe(0);
      expect(since.toDateString()).toBe(new Date().toDateString());
    });

    it("throws NotFound when the client does not exist", async () => {
      clientsService.findOne.mockResolvedValue(null);

      await expect(
        service.create(CLIENT_ID, { category: FeedbackCategory.FACILITIES, rating: 3 }),
      ).rejects.toBeInstanceOf(NotFoundException);
    });
  });

  describe("findAll", () => {
    it("hides the name and clientId of anonymous feedbacks", async () => {
      const pagination = { currentPage: 1, totalPages: 1, totalCount: 2, limit: 10 };
      repository.findAll.mockResolvedValue({
        data: [
          buildFeedback({ id: "a", anonymous: true, clientName: "Ana Secreta" }),
          buildFeedback({ id: "b", anonymous: false }),
        ],
        pagination,
      });

      const result = await service.findAll({ page: 1, limit: 10 });

      expect(result.pagination).toEqual(pagination);
      expect(result.data[0].clientName).toBe(ANONYMOUS_CLIENT_NAME);
      expect(result.data[0].clientId).toBeNull();
      expect(JSON.stringify(result.data[0])).not.toContain("Ana Secreta");
      expect(JSON.stringify(result.data[0])).not.toContain(CLIENT_ID);
      expect(result.data[1].clientName).toBe("Juan Pérez");
      expect(result.data[1].clientId).toBe(CLIENT_ID);
    });
  });

  describe("updateStatus", () => {
    it("throws NotFound for a missing id", async () => {
      repository.updateStatus.mockResolvedValue(null);

      await expect(
        service.updateStatus("507f1f77bcf86cd799439000", FeedbackStatus.RESOLVED),
      ).rejects.toBeInstanceOf(NotFoundException);
    });

    it("returns the updated feedback", async () => {
      repository.updateStatus.mockResolvedValue(
        buildFeedback({ status: FeedbackStatus.IN_REVIEW }),
      );

      const result = await service.updateStatus("x", FeedbackStatus.IN_REVIEW);

      expect(repository.updateStatus).toHaveBeenCalledWith("x", FeedbackStatus.IN_REVIEW);
      expect(result.status).toBe(FeedbackStatus.IN_REVIEW);
    });
  });
});
