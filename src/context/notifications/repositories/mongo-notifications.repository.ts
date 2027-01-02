import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { isValidObjectId, Model, Types } from "mongoose";

import {
    Notification,
    NotificationActor,
    NotificationReason,
    NotificationStatus,
} from "../schemas/notification.schema";
import {
    buildNotificationListQuery,
    markSentGuard,
    markSentUpdate,
    undoSentGuard,
    undoSentUpdate,
} from "./notification-queries";
import {
    NotificationListFilters,
    NotificationsRepository,
    NotificationSummary,
    SentContact,
} from "./notifications.repository";

@Injectable()
export class MongoNotificationsRepository implements NotificationsRepository {
    constructor(
        @InjectModel(Notification.name)
        private readonly notificationModel: Model<Notification>,
    ) { }

    async create(notification: Notification): Promise<Notification> {
        const newNotification = new this.notificationModel(notification);
        return await newNotification.save();
    }

    async findAll(
        offset: number,
        limit: number,
        filters: NotificationListFilters = {},
    ): Promise<Notification[]> {
        return await this.notificationModel
            .find(buildNotificationListQuery(filters))
            .populate("clientId", "name email")
            .sort({ createdAt: -1 })
            .skip(offset)
            .limit(limit)
            .exec();
    }

    async countNotifications(filters: NotificationListFilters = {}): Promise<number> {
        return await this.notificationModel
            .countDocuments(buildNotificationListQuery(filters))
            .exec();
    }

    async summarize(filters: NotificationListFilters = {}): Promise<NotificationSummary> {
        const query = buildNotificationListQuery(filters);
        const [total, sent, pending] = await Promise.all([
            this.notificationModel.countDocuments(query).exec(),
            this.notificationModel
                .countDocuments({ $and: [query, { status: NotificationStatus.COMPLETED }] })
                .exec(),
            this.notificationModel
                .countDocuments({ $and: [query, { status: NotificationStatus.PENDING }] })
                .exec(),
        ]);

        return { total, sent, pending };
    }

    async markSent(id: string, actor: NotificationActor, at: Date): Promise<Notification | null> {
        return await this.notificationModel
            .findOneAndUpdate({ _id: id, ...markSentGuard() }, markSentUpdate(actor, at), {
                new: true,
            })
            .populate("clientId", "name email")
            .exec();
    }

    async undoSent(
        id: string,
        actor: NotificationActor,
        at: Date,
        sentAfter: Date,
    ): Promise<Notification | null> {
        return await this.notificationModel
            .findOneAndUpdate(
                { _id: id, ...undoSentGuard(sentAfter) },
                undoSentUpdate(actor, at),
                { new: true },
            )
            .populate("clientId", "name email")
            .exec();
    }

    async findLatestSentContacts(clientIds: string[], perClient: number): Promise<SentContact[]> {
        const ids = clientIds
            .filter((id) => isValidObjectId(id))
            .map((id) => new Types.ObjectId(id));

        if (ids.length === 0) {
            return [];
        }

        const groups = await this.notificationModel
            .aggregate<{ _id: Types.ObjectId; contacts: any[] }>([
                { $match: { clientId: { $in: ids }, sentAt: { $ne: null } } },
                { $sort: { sentAt: -1 } },
                {
                    $group: {
                        _id: "$clientId",
                        contacts: {
                            $push: {
                                notificationId: "$_id",
                                sentAt: "$sentAt",
                                reason: "$reason",
                                sentByName: "$sentBy.name",
                            },
                        },
                    },
                },
                { $project: { contacts: { $slice: ["$contacts", perClient] } } },
            ])
            .exec();

        return groups.flatMap((group) =>
            group.contacts.map((contact) => ({
                notificationId: String(contact.notificationId),
                clientId: String(group._id),
                sentAt: contact.sentAt,
                reason: contact.reason,
                sentByName: contact.sentByName ?? null,
            })),
        );
    }

    async findById(id: string): Promise<Notification | null> {
        return await this.notificationModel
            .findById(id)
            .populate("clientId", "name email")
            .exec();
    }

    async update(
        id: string,
        notification: Partial<Notification>,
    ): Promise<Notification | null> {
        return await this.notificationModel
            .findByIdAndUpdate(id, notification, { new: true })
            .populate("clientId", "name email")
            .exec();
    }

    async findAllWithoutPagination(status?: string): Promise<Notification[]> {
        const filter: any = {};

        if (status && status !== "ALL") {
            filter.status = status;
        }

        return await this.notificationModel
            .find(filter)
            .populate("clientId", "name email")
            .sort({ createdAt: -1 })
            .exec();
    }

    async findClientIdsWithReason(
        reason: NotificationReason,
        clientIds: string[],
        since: Date | null,
    ): Promise<string[]> {
        const ids = clientIds
            .filter((id) => isValidObjectId(id))
            .map((id) => new Types.ObjectId(id));
        if (ids.length === 0) {
            return [];
        }

        const query: Record<string, unknown> = { reason, clientId: { $in: ids } };
        if (since) {
            query.createdAt = { $gte: since };
        }
        const found = await this.notificationModel.find(query).distinct("clientId").exec();
        return found.map(String);
    }

    async countPending(): Promise<number> {
        return await this.notificationModel
            .countDocuments({ status: NotificationStatus.PENDING })
            .exec();
    }

    async delete(id: string): Promise<Notification | null> {
        const notification = await this.notificationModel.findById(id).exec();
        if (!notification) {
            return null;
        }
        await this.notificationModel.findByIdAndDelete(id).exec();
        return notification;
    }

    async deletePendingByClientId(clientId: string): Promise<void> {
        await this.notificationModel.deleteMany({
            clientId,
            status: "PENDING",
            reason: "Inactividad",
        }).exec();
    }

    async deleteByClientId(clientId: string): Promise<boolean> {
        const result = await this.notificationModel.deleteMany({ clientId }).exec();
        return result.deletedCount > 0;
    }
}
