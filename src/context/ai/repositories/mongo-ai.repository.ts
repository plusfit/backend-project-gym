import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';

import type {
  AiActionRecord,
  AiFeedback,
  AiMessageRecord,
  AiOperation,
} from '../entities/ai.entity';
import { AiConversation } from '../schemas/ai-conversation.schema';
import { AiDailyUsage } from '../schemas/ai-daily-usage.schema';
import { AiMessage } from '../schemas/ai-message.schema';
import { AiActionOperation, AiPendingAction } from '../schemas/ai-pending-action.schema';
import { AiRepository } from './ai.repository';

const DUPLICATE_KEY = 11000;

function isDuplicateKey(error: unknown): boolean {
  return (error as { code?: number } | null)?.code === DUPLICATE_KEY;
}

@Injectable()
export class MongoAiRepository extends AiRepository {
  constructor(
    @InjectModel(AiConversation.name)
    private readonly conversationModel: Model<AiConversation>,
    @InjectModel(AiMessage.name)
    private readonly messageModel: Model<AiMessage>,
    @InjectModel(AiPendingAction.name)
    private readonly actionModel: Model<AiPendingAction>,
    @InjectModel(AiDailyUsage.name)
    private readonly usageModel: Model<AiDailyUsage>,
  ) {
    super();
  }

  async getEpoch(clientId: string): Promise<number> {
    const conversation = await this.conversationModel.findById(clientId).exec();
    return conversation?.epoch ?? 0;
  }

  async startNewEpoch(clientId: string): Promise<number> {
    const conversation = await this.conversationModel
      .findOneAndUpdate({ _id: clientId }, { $inc: { epoch: 1 } }, { new: true, upsert: true })
      .exec();
    return conversation.epoch;
  }

  async saveMessages(messages: Omit<AiMessageRecord, 'id'>[]): Promise<AiMessageRecord[]> {
    const saved = await this.messageModel.insertMany(messages);
    return saved.map(doc => this.toMessage(doc as unknown as AiMessage));
  }

  async listMessages(clientId: string, epoch: number, limit: number): Promise<AiMessageRecord[]> {
    const docs = await this.messageModel
      .find({ clientId, conversationEpoch: epoch, 'metrics.error': { $exists: false } })
      .sort({ createdAt: -1, _id: -1 })
      .limit(limit)
      .exec();
    return docs.map(doc => this.toMessage(doc)).reverse();
  }

  async setFeedback(
    clientId: string,
    messageId: string,
    feedback: AiFeedback | null,
  ): Promise<AiMessageRecord | null> {
    const doc = await this.messageModel
      .findOneAndUpdate(
        { _id: messageId, clientId, role: 'assistant' },
        feedback ? { $set: { feedback } } : { $unset: { feedback: 1 } },
        { new: true },
      )
      .exec();
    return doc ? this.toMessage(doc) : null;
  }

  async hasMessageForAction(clientId: string, actionId: string): Promise<boolean> {
    return (await this.messageModel.exists({ clientId, pendingActionId: actionId }).exec()) !== null;
  }

  async createAction(
    clientId: string,
    operations: AiOperation[],
    expiresAt: Date,
  ): Promise<AiActionRecord> {
    const doc = await this.actionModel.create({ clientId, operations, expiresAt, status: 'pending' });
    return this.toAction(doc);
  }

  async findAction(clientId: string, actionId: string): Promise<AiActionRecord | null> {
    const doc = await this.actionModel.findOne({ _id: actionId, clientId }).exec();
    return doc ? this.toAction(doc) : null;
  }

  async findActions(clientId: string, actionIds: string[]): Promise<AiActionRecord[]> {
    if (actionIds.length === 0) {
      return [];
    }
    const docs = await this.actionModel.find({ _id: { $in: actionIds }, clientId }).exec();
    return docs.map(doc => this.toAction(doc));
  }

  async claimAction(
    clientId: string,
    actionId: string,
    now: Date,
  ): Promise<AiActionRecord | 'busy' | null> {
    try {
      const doc = await this.actionModel
        .findOneAndUpdate(
          { _id: actionId, clientId, status: 'pending', expiresAt: { $gt: now } },
          { $set: { status: 'processing', processingAt: now } },
          { new: true },
        )
        .exec();
      return doc ? this.toAction(doc) : null;
    } catch (error) {
      if (isDuplicateKey(error)) {
        return 'busy';
      }
      throw error;
    }
  }

  async finishAction(
    clientId: string,
    actionId: string,
    status: 'confirmed' | 'failed',
    resultSummary: string,
  ): Promise<AiActionRecord | null> {
    const doc = await this.actionModel
      .findOneAndUpdate(
        { _id: actionId, clientId, status: 'processing' },
        { $set: { status, resultSummary } },
        { new: true },
      )
      .exec();
    return doc ? this.toAction(doc) : null;
  }

  async cancelAction(clientId: string, actionId: string, now: Date): Promise<AiActionRecord | null> {
    const doc = await this.actionModel
      .findOneAndUpdate(
        { _id: actionId, clientId, status: 'pending', expiresAt: { $gt: now } },
        { $set: { status: 'cancelled' } },
        { new: true },
      )
      .exec();
    return doc ? this.toAction(doc) : null;
  }

  async cancelPendingActions(clientId: string): Promise<void> {
    await this.actionModel
      .updateMany({ clientId, status: 'pending' }, { $set: { status: 'cancelled' } })
      .exec();
  }

  async markExpired(clientId: string, actionId: string, now: Date): Promise<void> {
    await this.actionModel
      .updateOne(
        { _id: actionId, clientId, status: 'pending', expiresAt: { $lte: now } },
        { $set: { status: 'expired' } },
      )
      .exec();
  }

  async failStaleActions(clientId: string, claimedBefore: Date, resultSummary: string): Promise<void> {
    await this.actionModel
      .updateMany(
        { clientId, status: 'processing', processingAt: { $lte: claimedBefore } },
        { $set: { status: 'failed', resultSummary } },
      )
      .exec();
  }

  async reserveDailyMessage(clientId: string, day: string, limit: number): Promise<number | null> {
    const _id = this.usageId(clientId, day);
    const reserve = async (upsert: boolean) => {
      const doc = await this.usageModel
        .findOneAndUpdate(
          { _id, count: { $lt: limit } },
          { $inc: { count: 1 } },
          { new: true, upsert },
        )
        .exec();
      return doc?.count ?? null;
    };

    try {
      return await reserve(true);
    } catch (error) {
      if (!isDuplicateKey(error)) {
        throw error;
      }
      // The day's document already exists: either the limit was reached or another
      // request created it first. Retrying without upsert tells them apart.
      return reserve(false);
    }
  }

  async releaseDailyMessage(clientId: string, day: string): Promise<void> {
    await this.usageModel
      .updateOne({ _id: this.usageId(clientId, day), count: { $gt: 0 } }, { $inc: { count: -1 } })
      .exec();
  }

  async getDailyCount(clientId: string, day: string): Promise<number> {
    const doc = await this.usageModel.findById(this.usageId(clientId, day)).exec();
    return doc?.count ?? 0;
  }

  private usageId(clientId: string, day: string): string {
    return `${clientId}:${day}`;
  }

  private toOperations(operations: AiActionOperation[]): AiOperation[] {
    return operations.map(({ type, scheduleId, summary }) => ({ type, scheduleId, summary }));
  }

  private toMessage(doc: AiMessage): AiMessageRecord {
    return {
      id: doc._id.toString(),
      clientId: doc.clientId.toString(),
      role: doc.role,
      content: doc.content,
      conversationEpoch: doc.conversationEpoch,
      createdAt: doc.createdAt,
      feedback: doc.feedback ?? undefined,
      pendingActionId: doc.pendingActionId?.toString(),
      proposal: doc.proposal
        ? {
            operations: this.toOperations(doc.proposal.operations),
            expiresAt: doc.proposal.expiresAt,
          }
        : undefined,
      metrics: doc.metrics,
    };
  }

  private toAction(doc: AiPendingAction): AiActionRecord {
    return {
      id: doc._id.toString(),
      clientId: doc.clientId.toString(),
      status: doc.status,
      operations: this.toOperations(doc.operations),
      expiresAt: doc.expiresAt,
      processingAt: doc.processingAt ?? undefined,
      resultSummary: doc.resultSummary ?? undefined,
    };
  }
}
