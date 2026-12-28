import mongoose from "mongoose";
import { afterAll, beforeEach, describe, expect, it, type Mock, vi } from "vitest";

import { MongoAiRepository } from "../../../../src/context/ai/repositories/mongo-ai.repository";
import { AiMessageSchema } from "../../../../src/context/ai/schemas/ai-message.schema";
import { AiPendingActionSchema } from "../../../../src/context/ai/schemas/ai-pending-action.schema";
import { CLIENT_ID, MONDAY_8 } from "./schedule-fakes";

const ACTION_ID = "64d000000000000000000001";
const NOW = new Date("2026-12-20T15:00:00Z");
const query = (value: unknown) => ({ exec: vi.fn().mockResolvedValue(value) });
const failedQuery = (error: unknown) => ({ exec: vi.fn().mockRejectedValue(error) });
const duplicateKey = Object.assign(new Error("dup"), { code: 11000 });

describe("MongoAiRepository", () => {
  // Never connected: it only provides real model casting for the mapping tests.
  const connection = mongoose.createConnection();
  const ActionModel = connection.model("AiPendingAction", AiPendingActionSchema.clone().set("autoIndex", false));
  const MessageModel = connection.model("AiMessage", AiMessageSchema.clone().set("autoIndex", false));
  const operations = [{ type: "enroll" as const, scheduleId: MONDAY_8, summary: "Alta" }];

  let actions: Record<string, Mock>;
  let usage: Record<string, Mock>;
  let messages: Record<string, Mock>;
  let repository: MongoAiRepository;

  beforeEach(() => {
    actions = { findOneAndUpdate: vi.fn(), findOne: vi.fn(), updateMany: vi.fn() };
    usage = { findOneAndUpdate: vi.fn() };
    messages = { findOneAndUpdate: vi.fn() };
    repository = new MongoAiRepository({} as never, messages as never, actions as never, usage as never);
  });

  afterAll(() => connection.close());

  it("claims only a live pending action of the client in a single update", async () => {
    const doc = new ActionModel({
      _id: ACTION_ID,
      clientId: CLIENT_ID,
      status: "processing",
      operations,
      expiresAt: NOW,
    });
    actions.findOneAndUpdate.mockReturnValue(query(doc));

    const claimed = await repository.claimAction(CLIENT_ID, ACTION_ID, NOW);

    expect(actions.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: ACTION_ID, clientId: CLIENT_ID, status: "pending", expiresAt: { $gt: NOW } },
      { $set: { status: "processing", processingAt: NOW } },
      { new: true },
    );
    expect(claimed).toMatchObject({ id: ACTION_ID, clientId: CLIENT_ID, operations });
  });

  it("reports busy when another action of the client is processing", async () => {
    actions.findOneAndUpdate.mockReturnValue(failedQuery(duplicateKey));
    await expect(repository.claimAction(CLIENT_ID, ACTION_ID, NOW)).resolves.toBe("busy");
  });

  describe("filters every query by client", () => {
    const action = () =>
      new ActionModel({ _id: ACTION_ID, clientId: CLIENT_ID, status: "pending", operations, expiresAt: NOW });

    it("listMessages", async () => {
      const chain = { sort: vi.fn(), limit: vi.fn(), exec: vi.fn(async () => []) };
      chain.sort.mockReturnValue(chain);
      chain.limit.mockReturnValue(chain);
      messages.find = vi.fn(() => chain);

      await repository.listMessages(CLIENT_ID, 3, 15);

      expect(messages.find.mock.calls).toEqual([
        [{ clientId: CLIENT_ID, conversationEpoch: 3, "metrics.error": { $exists: false } }],
      ]);
      expect(chain.sort).toHaveBeenCalledWith({ createdAt: -1, _id: -1 });
      expect(chain.limit).toHaveBeenCalledWith(15);
    });

    it("findAction", async () => {
      actions.findOne.mockReturnValue(query(action()));
      await expect(repository.findAction(CLIENT_ID, ACTION_ID)).resolves.toMatchObject({ id: ACTION_ID });
      expect(actions.findOne.mock.calls).toEqual([[{ _id: ACTION_ID, clientId: CLIENT_ID }]]);
    });

    it("findActions", async () => {
      actions.find = vi.fn(() => query([action()]));
      await expect(repository.findActions(CLIENT_ID, [ACTION_ID])).resolves.toHaveLength(1);
      expect(actions.find.mock.calls).toEqual([[{ _id: { $in: [ACTION_ID] }, clientId: CLIENT_ID }]]);
    });

    it("cancelAction", async () => {
      actions.findOneAndUpdate.mockReturnValue(query(action()));
      await repository.cancelAction(CLIENT_ID, ACTION_ID, NOW);
      expect(actions.findOneAndUpdate.mock.calls).toEqual([
        [
          { _id: ACTION_ID, clientId: CLIENT_ID, status: "pending", expiresAt: { $gt: NOW } },
          { $set: { status: "cancelled" } },
          { new: true },
        ],
      ]);
    });

    it("cancelPendingActions", async () => {
      actions.updateMany.mockReturnValue(query({}));
      await repository.cancelPendingActions(CLIENT_ID);
      expect(actions.updateMany.mock.calls).toEqual([
        [{ clientId: CLIENT_ID, status: "pending" }, { $set: { status: "cancelled" } }],
      ]);
    });

    it("failStaleActions", async () => {
      actions.updateMany.mockReturnValue(query({}));
      await repository.failStaleActions(CLIENT_ID, NOW, "x");
      expect(actions.updateMany.mock.calls).toEqual([
        [
          { clientId: CLIENT_ID, status: "processing", processingAt: { $lte: NOW } },
          { $set: { status: "failed", resultSummary: "x" } },
        ],
      ]);
    });

    it("releaseDailyMessage", async () => {
      usage.updateOne = vi.fn(() => query({}));
      await repository.releaseDailyMessage(CLIENT_ID, "2026-12-20");
      expect(usage.updateOne.mock.calls).toEqual([
        [{ _id: `${CLIENT_ID}:2026-12-20`, count: { $gt: 0 } }, { $inc: { count: -1 } }],
      ]);
    });
  });

  it("only expires pending actions by TTL and allows one processing action per client", () => {
    expect(AiPendingActionSchema.indexes()).toEqual([
      [
        { expiresAt: 1 },
        expect.objectContaining({ expireAfterSeconds: 0, partialFilterExpression: { status: "pending" } }),
      ],
      [
        { clientId: 1 },
        expect.objectContaining({ unique: true, partialFilterExpression: { status: "processing" } }),
      ],
    ]);
  });

  it("casts client ids, so string ids from the JWT match stored ones", () => {
    // `Types.ObjectId` instead of `Schema.Types.ObjectId` would silently create a Mixed path.
    expect(AiPendingActionSchema.path("clientId").instance).toBe("ObjectId");
    expect(AiMessageSchema.path("clientId").instance).toBe("ObjectId");
  });

  it("reserves a daily message with the limit in the filter", async () => {
    usage.findOneAndUpdate.mockReturnValue(query({ count: 1 }));

    await expect(repository.reserveDailyMessage(CLIENT_ID, "2026-12-20", 40)).resolves.toBe(1);
    expect(usage.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: `${CLIENT_ID}:2026-12-20`, count: { $lt: 40 } },
      { $inc: { count: 1 } },
      { new: true, upsert: true },
    );
  });

  it("tells the reached limit apart from a first-message race", async () => {
    usage.findOneAndUpdate.mockReturnValueOnce(failedQuery(duplicateKey)).mockReturnValueOnce(query(null));
    await expect(repository.reserveDailyMessage(CLIENT_ID, "d", 1)).resolves.toBeNull();

    usage.findOneAndUpdate
      .mockReturnValueOnce(failedQuery(duplicateKey))
      .mockReturnValueOnce(query({ count: 2 }));
    await expect(repository.reserveDailyMessage(CLIENT_ID, "d", 5)).resolves.toBe(2);
    expect(usage.findOneAndUpdate).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {
      new: true,
      upsert: false,
    });
  });

  it("scopes feedback by client and maps the proposal snapshot", async () => {
    const doc = new MessageModel({
      clientId: CLIENT_ID,
      role: "assistant",
      content: "x",
      conversationEpoch: 0,
      createdAt: NOW,
      pendingActionId: ACTION_ID,
      proposal: { operations, expiresAt: NOW },
    });
    messages.findOneAndUpdate.mockReturnValue(query(doc));

    const message = await repository.setFeedback(CLIENT_ID, doc.id, null);

    expect(messages.findOneAndUpdate).toHaveBeenCalledWith(
      { _id: doc.id, clientId: CLIENT_ID, role: "assistant" },
      { $unset: { feedback: 1 } },
      { new: true },
    );
    expect(message).toMatchObject({
      id: doc.id,
      pendingActionId: ACTION_ID,
      proposal: { operations, expiresAt: NOW },
    });
  });
});
