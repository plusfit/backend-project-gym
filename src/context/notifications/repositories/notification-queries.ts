import {
    NotificationActor,
    NotificationAttemptAction,
    NotificationStatus,
} from "../schemas/notification.schema";
import { NotificationListFilters } from "./notifications.repository";

/**
 * Mongo queries shared by the repository and its tests. Kept as pure functions
 * so the exact query the database receives can be evaluated in memory.
 */
export function buildNotificationListQuery(filters: NotificationListFilters = {}) {
    const query: Record<string, unknown> = {};

    if (filters.status) {
        query.status = filters.status;
    }

    if (filters.reason) {
        query.reason = filters.reason;
    }

    if (filters.sentBy) {
        query["sentBy.id"] = filters.sentBy;
    }

    if (filters.searchQ) {
        query.name = { $regex: filters.searchQ, $options: "i" };
    }

    if (filters.from || filters.to) {
        const range: Record<string, Date> = {};
        if (filters.from) range.$gte = filters.from;
        if (filters.to) range.$lte = filters.to;

        // A sent notification is dated by when it was sent, a pending one by
        // when it was created. A legacy COMPLETED record has no sentAt, so a
        // date filter leaves it out.
        query.$or = [
            { status: NotificationStatus.COMPLETED, sentAt: range },
            { status: NotificationStatus.PENDING, createdAt: range },
        ];
    }

    return query;
}

/** Matches a notification that mark-sent may still change. */
export function markSentGuard() {
    return { status: { $ne: NotificationStatus.COMPLETED } };
}

/** Matches a notification that undo-sent may still revert. */
export function undoSentGuard(sentAfter: Date) {
    return { status: NotificationStatus.COMPLETED, sentAt: { $gte: sentAfter } };
}

export function markSentUpdate(actor: NotificationActor, at: Date) {
    return {
        $set: { status: NotificationStatus.COMPLETED, sentAt: at, sentBy: actor },
        $push: { attempts: { at, by: actor, action: NotificationAttemptAction.SENT } },
    };
}

export function undoSentUpdate(actor: NotificationActor, at: Date) {
    return {
        $set: { status: NotificationStatus.PENDING, sentAt: null, sentBy: null },
        $push: { attempts: { at, by: actor, action: NotificationAttemptAction.UNDONE } },
    };
}
