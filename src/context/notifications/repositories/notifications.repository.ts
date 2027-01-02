import {
    Notification,
    NotificationActor,
    NotificationReason,
    NotificationStatus,
} from "../schemas/notification.schema";

export const NOTIFICATION_REPOSITORY = "NotificationsRepository";

/** Filters of the notifications list. Every field is optional. */
export interface NotificationListFilters {
    status?: NotificationStatus;
    reason?: NotificationReason;
    /** Staff user id stored in `sentBy.id`. */
    sentBy?: string;
    /** Lower bound on `sentAt` for sent notifications, `createdAt` for pending ones. */
    from?: Date;
    /** Upper bound (inclusive), same fields as `from`. */
    to?: Date;
    searchQ?: string;
}

export interface NotificationSummary {
    total: number;
    sent: number;
    pending: number;
}

/** One sent notification, reduced to what "last contact" needs. */
export interface SentContact {
    notificationId: string;
    clientId: string;
    sentAt: Date;
    reason: NotificationReason;
    sentByName: string | null;
}

export interface NotificationsRepository {
    create(notification: Notification): Promise<Notification>;
    findAll(offset: number, limit: number, filters?: NotificationListFilters): Promise<Notification[]>;
    countNotifications(filters?: NotificationListFilters): Promise<number>;
    summarize(filters?: NotificationListFilters): Promise<NotificationSummary>;
    findAllWithoutPagination(status?: string): Promise<Notification[]>;
    findById(id: string): Promise<Notification | null>;
    update(id: string, notification: Partial<Notification>): Promise<Notification | null>;
    /** Marks a not-yet-sent notification as sent; null when it does not exist or was already sent. */
    markSent(id: string, actor: NotificationActor, at: Date): Promise<Notification | null>;
    /** Reverts a notification sent at or after `sentAfter`; null when no such notification exists. */
    undoSent(id: string, actor: NotificationActor, at: Date, sentAfter: Date): Promise<Notification | null>;
    /** Sent notifications of the given clients, newest first, at most `perClient` per client. */
    findLatestSentContacts(clientIds: string[], perClient: number): Promise<SentContact[]>;
    /**
     * Read-only legacy lookup: which of `clientIds` have a notification of
     * `reason` created at or after `since` (any date when null).
     */
    findClientIdsWithReason(reason: NotificationReason, clientIds: string[], since: Date | null): Promise<string[]>;
    /** Legacy notifications still PENDING (they are no longer created). */
    countPending(): Promise<number>;
    delete(id: string): Promise<Notification | null>;
    deletePendingByClientId(clientId: string): Promise<void>;
    deleteByClientId(clientId: string): Promise<boolean>;
}
