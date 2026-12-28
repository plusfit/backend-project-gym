import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';
import { Schema as MongooseSchema, Types } from 'mongoose';

/** One continuous conversation per client. `_id` is the client id. */
@Schema({ collection: 'ai_conversations', timestamps: true })
export class AiConversation {
  @Prop({ type: MongooseSchema.Types.ObjectId, ref: 'Client', required: true })
  _id!: Types.ObjectId;

  /** Incremented by "Nueva charla"; older messages are kept for auditing. */
  @Prop({ type: Number, default: 0 })
  epoch!: number;
}

export const AiConversationSchema = SchemaFactory.createForClass(AiConversation);
