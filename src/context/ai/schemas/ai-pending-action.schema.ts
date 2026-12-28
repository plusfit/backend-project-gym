import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';

import type { AiOperationType, AiStoredActionStatus } from '../entities/ai.entity';

@Schema({ _id: false })
export class AiActionOperation {
  @Prop({ type: String, enum: ['enroll', 'unenroll'], required: true })
  type!: AiOperationType;

  @Prop({ type: String, required: true })
  scheduleId!: string;

  @Prop({ type: String, required: true })
  summary!: string;
}

export const AiActionOperationSchema = SchemaFactory.createForClass(AiActionOperation);

@Schema({ collection: 'ai_pending_actions', timestamps: true })
export class AiPendingAction {
  _id!: Types.ObjectId;

  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Client', required: true })
  clientId!: Types.ObjectId;

  @Prop({
    type: String,
    enum: ['pending', 'processing', 'confirmed', 'cancelled', 'expired', 'failed'],
    default: 'pending',
  })
  status!: AiStoredActionStatus;

  @Prop({ type: [AiActionOperationSchema], required: true })
  operations!: AiActionOperation[];

  @Prop({ type: Date, required: true })
  expiresAt!: Date;

  @Prop({ type: Date })
  processingAt?: Date;

  @Prop({ type: String })
  resultSummary?: string;
}

export const AiPendingActionSchema = SchemaFactory.createForClass(AiPendingAction);

// TTL only removes proposals nobody answered; resolved actions stay in the history.
AiPendingActionSchema.index(
  { expiresAt: 1 },
  { expireAfterSeconds: 0, partialFilterExpression: { status: 'pending' } },
);
// At most one action executing per client, so two proposals cannot run together
// and jointly break the weekly or one-slot-per-day limits.
AiPendingActionSchema.index(
  { clientId: 1 },
  { unique: true, partialFilterExpression: { status: 'processing' } },
);
