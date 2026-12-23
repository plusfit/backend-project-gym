import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';

import type { AiFeedback, AiRole, AiTurnMetrics } from '../entities/ai.entity';
import { AiActionOperation, AiActionOperationSchema } from './ai-pending-action.schema';

@Schema({ _id: false })
export class AiProposalSnapshot {
  @Prop({ type: [AiActionOperationSchema], required: true })
  operations!: AiActionOperation[];

  @Prop({ type: Date, required: true })
  expiresAt!: Date;
}

export const AiProposalSnapshotSchema = SchemaFactory.createForClass(AiProposalSnapshot);

@Schema({ collection: 'ai_messages' })
export class AiMessage {
  _id!: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Client', required: true })
  clientId!: Types.ObjectId;

  @Prop({ type: String, enum: ['user', 'assistant'], required: true })
  role!: AiRole;

  @Prop({ type: String, required: true })
  content!: string;

  @Prop({ type: Number, required: true })
  conversationEpoch!: number;

  @Prop({ type: Date, required: true })
  createdAt!: Date;

  @Prop({ type: String, enum: ['up', 'down'] })
  feedback?: AiFeedback;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'AiPendingAction' })
  pendingActionId?: Types.ObjectId;

  @Prop({ type: AiProposalSnapshotSchema })
  proposal?: AiProposalSnapshot;

  @Prop({ type: MongooseSchema.Types.Mixed })
  metrics?: AiTurnMetrics;
}

export const AiMessageSchema = SchemaFactory.createForClass(AiMessage);

AiMessageSchema.index({ clientId: 1, conversationEpoch: 1, createdAt: -1 });
