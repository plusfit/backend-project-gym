import { Prop, Schema, SchemaFactory } from '@nestjs/mongoose';

/**
 * Messages sent by a client in one Montevideo calendar day. `_id` is
 * "<clientId>:<YYYY-MM-DD>", so uniqueness never depends on a secondary index.
 */
@Schema({ collection: 'ai_daily_usage' })
export class AiDailyUsage {
  @Prop({ type: String, required: true })
  _id!: string;

  @Prop({ type: Number, default: 0 })
  count!: number;
}

export const AiDailyUsageSchema = SchemaFactory.createForClass(AiDailyUsage);
