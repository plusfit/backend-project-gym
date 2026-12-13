import { Prop, Schema, SchemaFactory } from "@nestjs/mongoose";
import { Document, Schema as MongooseSchema } from "mongoose";

export enum NotificationStatus {
    PENDING = "PENDING",
    COMPLETED = "COMPLETED",
}

export enum NotificationChannel {
    WHATSAPP_MANUAL = "whatsapp_manual",
    /** Reserved for the future WhatsApp Cloud API integration. */
    WHATSAPP_CLOUD = "whatsapp_cloud",
}

export enum NotificationAttemptAction {
    SENT = "sent",
    UNDONE = "undone",
}

/** Staff member who acted on a notification, as read from the auth token. */
export interface NotificationActor {
    id: string;
    name: string;
}

export interface NotificationAttempt {
    at: Date;
    by: NotificationActor;
    action: NotificationAttemptAction;
}

const NotificationActorSchema = new MongooseSchema<NotificationActor>(
    {
        id: { type: String, required: true },
        name: { type: String, required: true },
    },
    { _id: false },
);

const NotificationAttemptSchema = new MongooseSchema<NotificationAttempt>(
    {
        at: { type: Date, required: true },
        by: { type: NotificationActorSchema, required: true },
        action: {
            type: String,
            enum: Object.values(NotificationAttemptAction),
            required: true,
        },
    },
    { _id: false },
);

export enum NotificationReason {
    FIRST_TIME = "Primera vez",
    INACTIVITY = "Inactividad",
    BIRTHDAY = "Cumpleaños",
    WEEKLY_GOAL_COMPLETED = "Meta semanal completada",
}

@Schema({ timestamps: true })
export class Notification extends Document {
    @Prop({ type: MongooseSchema.Types.ObjectId, ref: "Client", required: true })
    clientId?: MongooseSchema.Types.ObjectId;

    @Prop({ type: String, required: true })
    name?: string;

    @Prop({
        type: String,
        enum: NotificationReason,
        required: true,
    })
    reason?: NotificationReason;

    @Prop({ type: String, required: false })
    phone?: string;

    @Prop({
        type: String,
        enum: NotificationStatus,
        default: NotificationStatus.PENDING,
    })
    status?: NotificationStatus;

    // Tracking fields. Documents stored before these existed have none of
    // them: the defaults below are applied when such a document is read, and
    // nothing rewrites it, so a legacy COMPLETED record keeps sentAt null.
    @Prop({ type: Date, default: null })
    sentAt?: Date | null;

    @Prop({ type: NotificationActorSchema, default: null })
    sentBy?: NotificationActor | null;

    @Prop({
        type: String,
        enum: Object.values(NotificationChannel),
        default: NotificationChannel.WHATSAPP_MANUAL,
    })
    channel?: NotificationChannel;

    @Prop({ type: [NotificationAttemptSchema], default: [] })
    attempts?: NotificationAttempt[];

    createdAt?: Date;
    updatedAt?: Date;
}

export const NotificationSchema = SchemaFactory.createForClass(Notification);
