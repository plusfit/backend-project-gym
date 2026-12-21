import { CampaignActor } from "../schemas/campaign.schema";
import { RecipientAction, RecipientStatus } from "../schemas/campaign-recipient.schema";
import { CampaignListFilters } from "./campaigns.repository";

/**
 * Mongo queries shared by the repository and its tests. Kept as pure functions
 * so the exact query the database receives can be evaluated in memory.
 */
export function buildCampaignListQuery(filters: CampaignListFilters = {}) {
    const query: Record<string, unknown> = {};

    if (filters.status) query.status = filters.status;
    if (filters.reason) query.reason = filters.reason;
    if (filters.source) query.source = filters.source;

    if (filters.from || filters.to) {
        const range: Record<string, Date> = {};
        if (filters.from) range.$gte = filters.from;
        if (filters.to) range.$lte = filters.to;
        query.createdAt = range;
    }

    return query;
}

/** A guarded recipient transition: applied only when the recipient matches `guard`. */
export interface RecipientTransition {
    guard: Record<string, unknown>;
    update: { $set: Record<string, unknown>; $push: { attempts: Record<string, unknown> } };
}

function attempt(action: RecipientAction, actor: CampaignActor, at: Date) {
    return { attempts: { at, by: actor, action } };
}

export function markSentTransition(actor: CampaignActor, at: Date): RecipientTransition {
    return {
        guard: { status: RecipientStatus.PENDING },
        update: {
            $set: { status: RecipientStatus.SENT, sentAt: at, sentBy: actor },
            $push: attempt(RecipientAction.SENT, actor, at),
        },
    };
}

/** Only a send made at or after `sentAfter` can still be undone. */
export function undoSentTransition(actor: CampaignActor, at: Date, sentAfter: Date): RecipientTransition {
    return {
        guard: { status: RecipientStatus.SENT, sentAt: { $gte: sentAfter } },
        update: {
            $set: { status: RecipientStatus.PENDING, sentAt: null, sentBy: null },
            $push: attempt(RecipientAction.UNDONE, actor, at),
        },
    };
}

/** A sent recipient keeps its send record: only a pending one can be removed. */
export function removeTransition(actor: CampaignActor, at: Date): RecipientTransition {
    return {
        guard: { status: RecipientStatus.PENDING },
        update: {
            $set: { status: RecipientStatus.REMOVED },
            $push: attempt(RecipientAction.REMOVED, actor, at),
        },
    };
}

export function restoreTransition(actor: CampaignActor, at: Date): RecipientTransition {
    return {
        guard: { status: RecipientStatus.REMOVED },
        update: {
            $set: { status: RecipientStatus.PENDING },
            $push: attempt(RecipientAction.RESTORED, actor, at),
        },
    };
}
