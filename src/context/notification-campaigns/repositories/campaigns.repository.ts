import {
    CampaignActor,
    CampaignFilters,
    CampaignReason,
    CampaignSource,
    CampaignStatus,
} from "../schemas/campaign.schema";
import { RecipientAttempt, RecipientStatus } from "../schemas/campaign-recipient.schema";
import { RecipientTransition } from "./campaign-queries";

export const CAMPAIGN_REPOSITORY = "CAMPAIGN_REPOSITORY";

export interface CampaignListFilters {
    status?: CampaignStatus;
    reason?: CampaignReason;
    source?: CampaignSource;
    from?: Date;
    to?: Date;
}

/** Plain stored campaign. Ids may be ObjectIds or strings: callers stringify them. */
export interface CampaignRecord {
    _id: any;
    title: string;
    reason: CampaignReason;
    messageTemplate: string;
    source: CampaignSource;
    filters: CampaignFilters | null;
    periodKey: string | null;
    status: CampaignStatus;
    createdBy: CampaignActor | null;
    createdAt: Date;
}

export type NewCampaign = Omit<CampaignRecord, "_id" | "createdAt">;

export interface RecipientRecord {
    _id: any;
    campaignId: any;
    clientId: any;
    name: string;
    phone: string;
    status: RecipientStatus;
    sentAt: Date | null;
    sentBy: CampaignActor | null;
    attempts: RecipientAttempt[];
}

export type NewRecipient = Omit<RecipientRecord, "_id">;

export interface RecipientStatusCount {
    campaignId: string;
    status: RecipientStatus;
    count: number;
}

export interface SentRecipient {
    recipientId: string;
    campaignId: string;
    clientId: string;
    sentAt: Date;
    sentByName: string | null;
}

export interface CampaignsRepository {
    createCampaign(campaign: NewCampaign): Promise<CampaignRecord>;
    /** Returns the campaign with this periodKey, creating it from `campaign` when missing. */
    findOrCreateByPeriodKey(campaign: NewCampaign & { periodKey: string }): Promise<CampaignRecord>;
    findCampaigns(filters: CampaignListFilters): Promise<CampaignRecord[]>;
    findCampaignById(id: string): Promise<CampaignRecord | null>;
    findCampaignsByIds(ids: string[]): Promise<CampaignRecord[]>;
    /** Campaign ids of `reason` and `source` created at or after `createdFrom` (any date when null). */
    findCampaignIds(reason: CampaignReason, source: CampaignSource, createdFrom: Date | null): Promise<string[]>;
    updateCampaignStatus(id: string, status: CampaignStatus): Promise<CampaignRecord | null>;
    countRecipientsByStatus(campaignIds: string[]): Promise<RecipientStatusCount[]>;
    /** Inserts the recipients not yet in the campaign; returns how many were inserted. */
    insertRecipients(recipients: NewRecipient[]): Promise<number>;
    findRecipients(campaignId: string): Promise<RecipientRecord[]>;
    findRecipient(campaignId: string, recipientId: string): Promise<RecipientRecord | null>;
    /** Applies the transition when the recipient matches its guard; null otherwise. */
    applyTransition(
        campaignId: string,
        recipientId: string,
        transition: RecipientTransition,
    ): Promise<RecipientRecord | null>;
    /**
     * Applies the transition to the client's recipients that match its guard in
     * the campaigns selected by `filters`; returns how many changed.
     */
    applyClientTransition(
        clientId: string,
        filters: CampaignListFilters,
        transition: RecipientTransition,
    ): Promise<number>;
    /** Up to `perClient` most recent sent recipients per client, newest first. */
    findLatestSent(clientIds: string[], perClient: number): Promise<SentRecipient[]>;
    /** Which of `clientIds` already are recipients of one of `campaignIds`. */
    findClientIdsInCampaigns(campaignIds: string[], clientIds: string[]): Promise<string[]>;
}
