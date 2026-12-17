import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Document, Schema as MongooseSchema } from 'mongoose';

import { FeedbackCategory } from '../../shared/enums/feedback-category.enum';
import { FeedbackStatus } from '../../shared/enums/feedback-status.enum';

@Schema({ collection: 'feedbacks', timestamps: true })
export class Feedback {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Client', required: true })
  clientId!: string;

  @Prop({ type: String, required: true })
  clientName!: string;

  @Prop({ type: String, enum: Object.values(FeedbackCategory), required: true })
  category!: FeedbackCategory;

  @Prop({ type: Number, min: 1, max: 5, required: false })
  rating?: number;

  @Prop({ type: String, trim: true, maxlength: 1000, required: false })
  comment?: string;

  @Prop({ type: Boolean, default: false })
  anonymous!: boolean;

  @Prop({
    type: String,
    enum: Object.values(FeedbackStatus),
    default: FeedbackStatus.NEW,
  })
  status!: FeedbackStatus;

  // Reservado para multi-tenant (ver BACK_MULTITENANT_PLAN.md)
  @Prop({ type: MongooseSchema.Types.ObjectId, required: false })
  branchId?: string;

  createdAt?: Date;
  updatedAt?: Date;
}

export const FeedbackSchema = SchemaFactory.createForClass(Feedback);
export type FeedbackDocument = Feedback & Document;

// Indexes
FeedbackSchema.index({ createdAt: -1 });
FeedbackSchema.index({ status: 1 });
FeedbackSchema.index({ clientId: 1 });
