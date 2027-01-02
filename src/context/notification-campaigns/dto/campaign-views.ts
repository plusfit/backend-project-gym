import { SkippedRecipient } from "@/src/context/notifications/dto/bulk-send.dto";

import {
    CampaignActor,
    CampaignFilters,
    CampaignReason,
    CampaignSource,
    CampaignStatus,
} from "../schemas/campaign.schema";
import { RecipientAttempt, RecipientStatus } from "../schemas/campaign-recipient.schema";

export interface CampaignCounts {
    total: number;
    sent: number;
    pending: number;
    removed: number;
}

export interface CampaignView {
    id: string;
    title: string;
    reason: CampaignReason;
    messageTemplate: string;
    source: CampaignSource;
    filters: CampaignFilters | null;
    periodKey: string | null;
    status: CampaignStatus;
    createdBy: CampaignActor | null;
    createdAt: Date;
    counts: CampaignCounts;
}

export interface RecipientView {
    id: string;
    campaignId: string;
    clientId: string;
    name: string;
    phone: string;
    status: RecipientStatus;
    sentAt: Date | null;
    sentBy: CampaignActor | null;
    attempts: RecipientAttempt[];
}

export interface RecipientLastContact {
    sentAt: Date;
    campaignTitle: string | null;
    sentByName: string | null;
}

export interface RecipientDetail extends RecipientView {
    message: string;
    waLink: string;
    flags: {
        /** Absent for a Trainer, who cannot see payment status. */
        hasPaid?: boolean;
        disabled: boolean;
        lastContact: RecipientLastContact | null;
    };
}

export interface CampaignDetail {
    campaign: CampaignView;
    recipients: RecipientDetail[];
}

export interface CreateCampaignResponse {
    campaign: CampaignView;
    skipped: SkippedRecipient[];
}

export interface AddRecipientsResponse extends CampaignDetail {
    skipped: SkippedRecipient[];
}
