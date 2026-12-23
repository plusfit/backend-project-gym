import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Schema as MongooseSchema } from "mongoose";

export enum CampaignReason {
    OVERDUE_PAYMENT = "overdue_payment",
    SPECIAL_EVENT = "special_event",
    INACTIVITY = "inactivity",
    BIRTHDAY = "birthday",
    FIRST_TIME = "first_time",
    WEEKLY_GOAL = "weekly_goal",
    OTHER = "other",
}

export enum CampaignSource {
    MANUAL = "manual",
    AUTOMATIC = "automatic",
}

export enum CampaignStatus {
    OPEN = "open",
    CLOSED = "closed",
}

/** Staff member who acted, as read from the auth token. */
export interface CampaignActor {
    id: string;
    name: string;
}

/** Same shape as the bulk-send screen filters. */
export interface CampaignFilters {
    searchQ?: string;
    withoutPlan?: boolean;
    disabled?: boolean;
    overdue?: boolean;
}

export const CampaignActorSchema = new MongooseSchema<CampaignActor>(
    {
        id: { type: String, required: true },
        name: { type: String, required: true },
    },
    { _id: false },
);

@Schema({ timestamps: true, collection: "notification_campaigns" })
export class Campaign extends Document {
    @Prop({ type: String, required: true })
    title!: string;

    @Prop({ type: String, enum: Object.values(CampaignReason), required: true })
    reason!: CampaignReason;

    @Prop({ type: String, required: true })
    messageTemplate!: string;

    @Prop({ type: String, enum: Object.values(CampaignSource), required: true })
    source!: CampaignSource;

    @Prop({ type: MongooseSchema.Types.Mixed, default: null })
    filters?: CampaignFilters | null;

    /** Automatic campaigns only, e.g. "birthday:2026-12-21". */
    @Prop({ type: String, default: null })
    periodKey?: string | null;

    @Prop({ type: String, enum: Object.values(CampaignStatus), default: CampaignStatus.OPEN })
    status!: CampaignStatus;

    @Prop({ type: CampaignActorSchema, default: null })
    createdBy?: CampaignActor | null;

    createdAt?: Date;
    updatedAt?: Date;
}

export const CampaignSchema = SchemaFactory.createForClass(Campaign);

// One automatic campaign per reason and period; manual campaigns have none.
CampaignSchema.index(
    { periodKey: 1 },
    { unique: true, partialFilterExpression: { periodKey: { $type: "string" } } },
);
CampaignSchema.index({ createdAt: -1 });
