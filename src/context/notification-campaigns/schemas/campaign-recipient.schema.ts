import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Schema as MongooseSchema, Types } from "mongoose";

import { CampaignActor, CampaignActorSchema } from "./campaign.schema";

export enum RecipientStatus {
    PENDING = "pending",
    SENT = "sent",
    REMOVED = "removed",
}

export enum RecipientAction {
    ADDED = "added",
    SENT = "sent",
    UNDONE = "undone",
    REMOVED = "removed",
    RESTORED = "restored",
}

export interface RecipientAttempt {
    at: Date;
    by: CampaignActor;
    action: RecipientAction;
}

const RecipientAttemptSchema = new MongooseSchema<RecipientAttempt>(
    {
        at: { type: Date, required: true },
        by: { type: CampaignActorSchema, required: true },
        action: { type: String, enum: Object.values(RecipientAction), required: true },
    },
    { _id: false },
);

@Schema({ timestamps: true, collection: "notification_campaign_recipients" })
export class CampaignRecipient extends Document {
    @Prop({ type: MongooseSchema.Types.ObjectId, ref: "Campaign", required: true })
    campaignId!: Types.ObjectId;

    @Prop({ type: MongooseSchema.Types.ObjectId, ref: "Client", required: true })
    clientId!: Types.ObjectId;

    /** Snapshot at creation. */
    @Prop({ type: String, default: "" })
    name!: string;

    /** E.164 snapshot at creation. */
    @Prop({ type: String, required: true })
    phone!: string;

    @Prop({ type: String, enum: Object.values(RecipientStatus), default: RecipientStatus.PENDING })
    status!: RecipientStatus;

    @Prop({ type: Date, default: null })
    sentAt?: Date | null;

    @Prop({ type: CampaignActorSchema, default: null })
    sentBy?: CampaignActor | null;

    @Prop({ type: [RecipientAttemptSchema], default: [] })
    attempts!: RecipientAttempt[];

    createdAt?: Date;
    updatedAt?: Date;
}

export const CampaignRecipientSchema = SchemaFactory.createForClass(CampaignRecipient);

CampaignRecipientSchema.index({ campaignId: 1, clientId: 1 }, { unique: true });
CampaignRecipientSchema.index({ clientId: 1, status: 1, sentAt: -1 });
