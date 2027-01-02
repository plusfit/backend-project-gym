import { BadRequestException, UnauthorizedException } from "@nestjs/common";

import { CampaignReason } from "../../notification-campaigns/schemas/campaign.schema";
import { NotificationListFilters, NotificationSummary } from "../repositories/notifications.repository";
import {
    Notification,
    NotificationActor,
    NotificationReason,
    NotificationStatus,
} from "../schemas/notification.schema";

/** Campaign reasons in the wording last contact has always used. */
export const CONTACT_REASON_LABELS: Record<CampaignReason, string> = {
    [CampaignReason.FIRST_TIME]: NotificationReason.FIRST_TIME,
    [CampaignReason.INACTIVITY]: NotificationReason.INACTIVITY,
    [CampaignReason.BIRTHDAY]: NotificationReason.BIRTHDAY,
    [CampaignReason.WEEKLY_GOAL]: NotificationReason.WEEKLY_GOAL_COMPLETED,
    [CampaignReason.OVERDUE_PAYMENT]: "Pago atrasado",
    [CampaignReason.SPECIAL_EVENT]: "Evento especial",
    [CampaignReason.OTHER]: "Otro",
};

/** Last time a client was contacted, as shown next to a notification or on the client profile. */
export interface ClientLastContact {
    sentAt: Date;
    /** A NotificationReason or one of CONTACT_REASON_LABELS. */
    reason: string;
    sentByName: string | null;
}

export type NotificationListItem = Notification & {
    clientLastContact: ClientLastContact | null;
};

export interface NotificationListResponse {
    data: NotificationListItem[];
    total: number;
    page: number;
    limit: number;
    summary: NotificationSummary;
}

/** Raw query string of GET /notifications. */
export interface NotificationListQuery {
    status?: string;
    reason?: string;
    sentBy?: string;
    from?: string;
    to?: string;
    searchQ?: string;
}

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;

export function parseDate(name: string, value: string, endOfDay: boolean): Date {
    const date = new Date(value);
    if (Number.isNaN(date.getTime())) {
        throw new BadRequestException(`Invalid '${name}' date: expected an ISO 8601 date`);
    }
    // A bare day as upper bound means "up to the end of that day" (UTC).
    if (endOfDay && DATE_ONLY.test(value)) {
        date.setUTCHours(23, 59, 59, 999);
    }
    return date;
}

/**
 * Validates the list query and turns it into repository filters. Unknown
 * values are rejected with 400 instead of silently returning everything.
 * `status=ALL` keeps meaning "no status filter", as before.
 */
export function toNotificationListFilters(query: NotificationListQuery): NotificationListFilters {
    const filters: NotificationListFilters = {};

    if (query.status && query.status !== "ALL") {
        if (!Object.values(NotificationStatus).includes(query.status as NotificationStatus)) {
            throw new BadRequestException(
                `Invalid status: expected one of ${Object.values(NotificationStatus).join(", ")}`,
            );
        }
        filters.status = query.status as NotificationStatus;
    }

    if (query.reason) {
        if (!Object.values(NotificationReason).includes(query.reason as NotificationReason)) {
            throw new BadRequestException(
                `Invalid reason: expected one of ${Object.values(NotificationReason).join(", ")}`,
            );
        }
        filters.reason = query.reason as NotificationReason;
    }

    if (query.sentBy) filters.sentBy = query.sentBy;
    if (query.searchQ) filters.searchQ = query.searchQ;
    if (query.from) filters.from = parseDate("from", query.from, false);
    if (query.to) filters.to = parseDate("to", query.to, true);

    if (filters.from && filters.to && filters.from > filters.to) {
        throw new BadRequestException("'from' must not be after 'to'");
    }

    return filters;
}

/** Staff member from the decoded access token (the token carries the user document). */
export function toNotificationActor(user: any): NotificationActor {
    const id = user?._id ?? user?.id;
    if (!id) {
        throw new UnauthorizedException("Usuario no identificado en el token");
    }
    const name = user.userInfo?.name || user.name || user.email || String(id);
    return { id: String(id), name };
}
