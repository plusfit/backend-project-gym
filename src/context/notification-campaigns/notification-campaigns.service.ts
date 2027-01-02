import {
    BadRequestException,
    ConflictException,
    ForbiddenException,
    Inject,
    Injectable,
    Logger,
    NotFoundException,
} from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { isValidObjectId, Model } from "mongoose";

import { buildClientFilterQuery } from "@/src/context/clients/utils/client-filter-query";
import { SkippedRecipient } from "@/src/context/notifications/dto/bulk-send.dto";
import { parseDate } from "@/src/context/notifications/dto/notification-list.dto";
import { resolveRecipients } from "@/src/context/notifications/recipient-resolution";
import { EClientRole } from "@/src/context/shared/enums/clients-role.enum";
import {
    interpolateName,
    normalizeWhatsAppMessage,
} from "@/src/context/shared/utils/whatsapp-message.utils";

import { montevideoDay, montevideoIsoWeek } from "./campaign-period";
import {
    AddRecipientsResponse,
    CampaignCounts,
    CampaignDetail,
    CampaignView,
    CreateCampaignResponse,
    RecipientDetail,
    RecipientView,
} from "./dto/campaign-views";
import { CampaignFiltersDto, CreateCampaignDto } from "./dto/create-campaign.dto";
import {
    AUTOMATIC_CAMPAIGN_DEFAULTS,
    SYSTEM_ACTOR,
    UNDO_SENT_WINDOW_MINUTES,
    UNDO_WINDOW_EXPIRED_MESSAGE,
} from "./notification-campaigns.constants";
import {
    markSentTransition,
    RecipientTransition,
    removeTransition,
    restoreTransition,
    undoSentTransition,
} from "./repositories/campaign-queries";
import type { CampaignsRepository } from "./repositories/campaigns.repository";
import {
    CAMPAIGN_REPOSITORY,
    CampaignListFilters,
    CampaignRecord,
    NewRecipient,
    RecipientRecord,
    SentRecipient,
} from "./repositories/campaigns.repository";
import {
    CampaignActor,
    CampaignFilters,
    CampaignReason,
    CampaignSource,
    CampaignStatus,
} from "./schemas/campaign.schema";
import { RecipientAction, RecipientStatus } from "./schemas/campaign-recipient.schema";

export const CAMPAIGN_CLOSED_MESSAGE = "Campaign is closed";
export const PAYMENT_CAMPAIGN_FORBIDDEN_MESSAGE = "Solo un administrador puede crear campañas de pagos pendientes";

/**
 * Sent recipients read per client when payment campaigns must be skipped to
 * find the last contact. Two are enough when nothing is skipped.
 */
const LAST_CONTACT_LOOKBACK = 1000;

/** One send of a campaign the reader may know about. */
export interface CampaignContact extends SentRecipient {
    /** Null when the campaign no longer exists. */
    campaign: CampaignRecord | null;
}

export type AutomaticReason = keyof typeof AUTOMATIC_CAMPAIGN_DEFAULTS;

/** Raw query string of GET /notification-campaigns. */
export interface CampaignListQuery {
    status?: string;
    reason?: string;
    source?: string;
    from?: string;
    to?: string;
}

export interface AppendResult {
    /** Null when no client had a valid phone: an automatic campaign is never created empty. */
    campaign: CampaignView | null;
    /** Recipients actually inserted: clients already in the campaign are not counted. */
    added: number;
    skipped: SkippedRecipient[];
}

export interface AppendOptions {
    now?: Date;
}

const DAILY_REASONS: AutomaticReason[] = [
    CampaignReason.FIRST_TIME,
    CampaignReason.INACTIVITY,
    CampaignReason.BIRTHDAY,
    CampaignReason.WEEKLY_GOAL,
];

function parseEnum<T extends string>(name: string, value: string | undefined, allowed: T[]): T | undefined {
    if (!value) return undefined;
    if (!allowed.includes(value as T)) {
        throw new BadRequestException(`Invalid ${name}: expected one of ${allowed.join(", ")}`);
    }
    return value as T;
}

/** Validates the list query; unknown values are rejected with 400 instead of ignored. */
export function toCampaignListFilters(query: CampaignListQuery): CampaignListFilters {
    const filters: CampaignListFilters = {
        status: parseEnum("status", query.status, Object.values(CampaignStatus)),
        reason: parseEnum("reason", query.reason, Object.values(CampaignReason)),
        source: parseEnum("source", query.source, Object.values(CampaignSource)),
    };
    if (query.from) filters.from = parseDate("from", query.from, false);
    if (query.to) filters.to = parseDate("to", query.to, true);

    if (filters.from && filters.to && filters.from > filters.to) {
        throw new BadRequestException("'from' must not be after 'to'");
    }

    for (const key of Object.keys(filters) as (keyof CampaignListFilters)[]) {
        if (filters[key] === undefined) delete filters[key];
    }
    return filters;
}

/** Period key of the automatic campaign of `reason` that `now` belongs to. */
export function automaticPeriodKey(reason: AutomaticReason, now: Date): string {
    if (reason === CampaignReason.OVERDUE_PAYMENT) {
        return `${reason}:${montevideoIsoWeek(now)}`;
    }
    if (!DAILY_REASONS.includes(reason)) {
        throw new Error(`No automatic campaign for reason ${reason}`);
    }
    return `${reason}:${montevideoDay(now)}`;
}

/** wa.me link that opens a chat with `phone` (E.164) and the message typed in. */
export function toWaLink(phone: string, message: string): string {
    return `https://wa.me/${phone.replace(/\D/g, "")}?text=${encodeURIComponent(message)}`;
}

/** A campaign whose recipients are overdue clients: being in it tells their payment status. */
function isPaymentCampaign({ reason, filters }: Pick<CampaignRecord, "reason" | "filters">): boolean {
    return reason === CampaignReason.OVERDUE_PAYMENT || filters?.overdue === true;
}

function toFiltersView(filters: CampaignFilters | null, canSeePayments: boolean): CampaignFilters | null {
    if (!filters || canSeePayments) return filters ?? null;
    const visible = { ...filters };
    delete visible.overdue;
    return visible;
}

function toCampaignView(
    campaign: CampaignRecord,
    counts: CampaignCounts | undefined,
    canSeePayments: boolean,
): CampaignView {
    return {
        id: String(campaign._id),
        title: campaign.title,
        reason: campaign.reason,
        messageTemplate: campaign.messageTemplate,
        source: campaign.source,
        filters: toFiltersView(campaign.filters, canSeePayments),
        periodKey: campaign.periodKey ?? null,
        status: campaign.status,
        createdBy: campaign.createdBy ?? null,
        createdAt: campaign.createdAt,
        counts: counts ?? { total: 0, sent: 0, pending: 0, removed: 0 },
    };
}

function toRecipientView(recipient: RecipientRecord): RecipientView {
    return {
        id: String(recipient._id),
        campaignId: String(recipient.campaignId),
        clientId: String(recipient.clientId),
        name: recipient.name,
        phone: recipient.phone,
        status: recipient.status,
        sentAt: recipient.sentAt ?? null,
        sentBy: recipient.sentBy ?? null,
        attempts: recipient.attempts ?? [],
    };
}

function toFilters(dto: CampaignFiltersDto): CampaignFilters {
    const filters: CampaignFilters = {};
    if (dto.searchQ) filters.searchQ = dto.searchQ;
    if (dto.withoutPlan !== undefined) filters.withoutPlan = dto.withoutPlan;
    if (dto.disabled !== undefined) filters.disabled = dto.disabled;
    if (dto.overdue !== undefined) filters.overdue = dto.overdue;
    return filters;
}

/** Same client query as the bulk-send screen: CLIENT role plus its filters. */
export function clientQueryForFilters(filters: CampaignFilters) {
    const { searchQ, withoutPlan, disabled, overdue } = filters;
    return buildClientFilterQuery({
        name: searchQ,
        email: searchQ,
        CI: searchQ,
        role: EClientRole.CLIENT,
        withoutPlan,
        disabled,
        overdue,
    });
}

/**
 * `canSeePayments` is false for a Trainer: payment campaigns then do not exist
 * (404 by id, absent from lists), cannot be created, and the responses carry no
 * payment data. The controller always passes it; the automatic generators
 * act for the system and see everything.
 */
@Injectable()
export class NotificationCampaignsService {
    private readonly logger = new Logger(NotificationCampaignsService.name);

    constructor(
        @Inject(CAMPAIGN_REPOSITORY)
        private readonly repository: CampaignsRepository,
        @InjectModel("Client")
        private readonly clientModel: Model<any>,
    ) {}

    async create(
        dto: CreateCampaignDto,
        actor: CampaignActor,
        canSeePayments = true,
    ): Promise<CreateCampaignResponse> {
        if (!canSeePayments && isPaymentCampaign({ reason: dto.reason, filters: dto.filters ?? null })) {
            throw new ForbiddenException(PAYMENT_CAMPAIGN_FORBIDDEN_MESSAGE);
        }

        const hasFilters = dto.filters !== undefined;
        const hasClientIds = dto.clientIds !== undefined;
        if (hasFilters === hasClientIds) {
            throw new BadRequestException("Send either filters or clientIds");
        }

        const filters = hasFilters ? toFilters(dto.filters as CampaignFiltersDto) : null;
        const clients = filters
            ? await this.clientModel.find(clientQueryForFilters(filters)).exec()
            : await this.findClients(dto.clientIds as string[]);
        const requestedIds = filters
            ? clients.map((client: any) => String(client._id))
            : [...new Set(dto.clientIds as string[])];

        const campaign = await this.repository.createCampaign({
            title: dto.title.trim(),
            reason: dto.reason,
            messageTemplate: normalizeWhatsAppMessage(dto.messageTemplate),
            source: CampaignSource.MANUAL,
            filters,
            periodKey: null,
            status: CampaignStatus.OPEN,
            createdBy: actor,
        });

        const { skipped } = await this.insertResolved(campaign, requestedIds, clients, actor, new Date());
        return { campaign: await this.withCounts(campaign, canSeePayments), skipped };
    }

    async list(query: CampaignListQuery, canSeePayments = true): Promise<{ items: CampaignView[] }> {
        const found = await this.repository.findCampaigns(toCampaignListFilters(query));
        const campaigns = canSeePayments ? found : found.filter((campaign) => !isPaymentCampaign(campaign));
        const counts = await this.countsFor(campaigns.map((campaign) => String(campaign._id)));
        return {
            items: campaigns.map((campaign) =>
                toCampaignView(campaign, counts.get(String(campaign._id)), canSeePayments),
            ),
        };
    }

    async detail(id: string, canSeePayments = true): Promise<CampaignDetail> {
        const campaign = await this.findCampaign(id, canSeePayments);
        const recipients = await this.repository.findRecipients(id);
        const clientIds = [...new Set(recipients.map((recipient) => String(recipient.clientId)))];

        const [clients, contacts, counts] = await Promise.all([
            this.findClients(clientIds),
            this.findLatestContacts(clientIds, canSeePayments),
            this.countsFor([id]),
        ]);
        const clientsById = new Map(clients.map((client: any) => [String(client._id), client]));

        const details: RecipientDetail[] = recipients.map((record) => {
            const recipient = toRecipientView(record);
            const client = clientsById.get(recipient.clientId);
            const message = interpolateName(campaign.messageTemplate, recipient.name);
            const other = contacts.find(
                (sent) => sent.clientId === recipient.clientId && sent.recipientId !== recipient.id,
            );

            return {
                ...recipient,
                message,
                waLink: toWaLink(recipient.phone, message),
                flags: {
                    ...(canSeePayments && {
                        hasPaid:
                            campaign.reason === CampaignReason.OVERDUE_PAYMENT &&
                            Boolean(client) &&
                            (client.availableDays ?? 0) > 0,
                    }),
                    disabled: !client || client.disabled === true,
                    lastContact: other
                        ? {
                              sentAt: other.sentAt,
                              campaignTitle: other.campaign?.title ?? null,
                              sentByName: other.sentByName,
                          }
                        : null,
                },
            };
        });

        return { campaign: toCampaignView(campaign, counts.get(id), canSeePayments), recipients: details };
    }

    /**
     * Most recent sends of each client, newest first per client; undone sends
     * do not count. At least the latest two when the client has them: when the
     * newest is the recipient being shown, the second is the answer.
     */
    async findLatestContacts(clientIds: string[], canSeePayments: boolean): Promise<CampaignContact[]> {
        const sent = await this.repository.findLatestSent(clientIds, canSeePayments ? 2 : LAST_CONTACT_LOOKBACK);
        const campaigns = await this.repository.findCampaignsByIds([...new Set(sent.map((item) => item.campaignId))]);
        const byId = new Map(campaigns.map((campaign) => [String(campaign._id), campaign]));
        return sent
            .map((item) => ({ ...item, campaign: byId.get(item.campaignId) ?? null }))
            .filter(({ campaign }) => canSeePayments || (campaign !== null && !isPaymentCampaign(campaign)));
    }

    /** Adds clients to the campaign. Idempotent: clients already in it are left as they are. */
    async addRecipients(
        id: string,
        clientIds: string[],
        actor: CampaignActor,
        canSeePayments = true,
    ): Promise<AddRecipientsResponse> {
        const campaign = await this.findOpenCampaign(id, canSeePayments);
        const uniqueIds = [...new Set(clientIds)];
        const clients = await this.findClients(uniqueIds);
        const { skipped } = await this.insertResolved(campaign, uniqueIds, clients, actor, new Date());
        return { ...(await this.detail(id, canSeePayments)), skipped };
    }

    async removeRecipient(
        id: string,
        recipientId: string,
        actor: CampaignActor,
        canSeePayments = true,
    ): Promise<RecipientView> {
        return this.transition(id, recipientId, canSeePayments, removeTransition(actor, new Date()), (current) => {
            if (current.status === RecipientStatus.SENT) {
                throw new ConflictException("A sent recipient cannot be removed; undo the send first");
            }
            return current;
        });
    }

    async restoreRecipient(
        id: string,
        recipientId: string,
        actor: CampaignActor,
        canSeePayments = true,
    ): Promise<RecipientView> {
        return this.transition(id, recipientId, canSeePayments, restoreTransition(actor, new Date()), (current) => current);
    }

    /** Idempotent: an already sent recipient comes back unchanged. */
    async markSent(
        id: string,
        recipientId: string,
        actor: CampaignActor,
        canSeePayments = true,
    ): Promise<RecipientView> {
        return this.transition(id, recipientId, canSeePayments, markSentTransition(actor, new Date()), (current) => {
            if (current.status === RecipientStatus.REMOVED) {
                throw new ConflictException("A removed recipient cannot be marked as sent; restore it first");
            }
            return current;
        });
    }

    /** Reverts a mark-sent made less than UNDO_SENT_WINDOW_MINUTES ago; a non-sent recipient comes back unchanged. */
    async undoSent(
        id: string,
        recipientId: string,
        actor: CampaignActor,
        canSeePayments = true,
    ): Promise<RecipientView> {
        const now = new Date();
        const sentAfter = new Date(now.getTime() - UNDO_SENT_WINDOW_MINUTES * 60_000);
        return this.transition(id, recipientId, canSeePayments, undoSentTransition(actor, now, sentAfter), (current) => {
            if (current.status === RecipientStatus.SENT) {
                throw new ConflictException(UNDO_WINDOW_EXPIRED_MESSAGE);
            }
            return current;
        });
    }

    async close(id: string, canSeePayments = true): Promise<CampaignView> {
        return this.setStatus(id, CampaignStatus.CLOSED, canSeePayments);
    }

    async reopen(id: string, canSeePayments = true): Promise<CampaignView> {
        return this.setStatus(id, CampaignStatus.OPEN, canSeePayments);
    }

    /**
     * Appends clients to the automatic campaign of `reason` for the period of
     * `now`, creating it with that reason's default message when missing and at
     * least one client has a valid phone.
     * Idempotent per client: a client already in the campaign is left as is.
     */
    async appendToAutomaticCampaign(
        reason: AutomaticReason,
        clients: any[],
        options: AppendOptions = {},
    ): Promise<AppendResult> {
        const now = options.now ?? new Date();
        const periodKey = automaticPeriodKey(reason, now);
        const clientIds = [...new Set(clients.map((client) => String(client._id)))];

        const reachable = resolveRecipients(clientIds, clients);
        if (reachable.recipients.length === 0) {
            this.warnSkipped(periodKey, reachable.skipped);
            return { campaign: null, added: 0, skipped: reachable.skipped };
        }

        const defaults = AUTOMATIC_CAMPAIGN_DEFAULTS[reason];
        const campaign = await this.repository.findOrCreateByPeriodKey({
            title: defaults.title,
            reason,
            messageTemplate: defaults.messageTemplate,
            source: CampaignSource.AUTOMATIC,
            filters: null,
            periodKey,
            status: CampaignStatus.OPEN,
            createdBy: null,
        });

        const { added, skipped } = await this.insertResolved(campaign, clientIds, clients, SYSTEM_ACTOR, now);
        this.warnSkipped(periodKey, skipped);
        return { campaign: await this.withCounts(campaign, true), added, skipped };
    }

    /**
     * Takes a client who came back to the gym out of the open automatic
     * inactivity campaigns where they are still pending. Returns how many.
     */
    async removeReturnedClient(clientId: string): Promise<number> {
        return this.repository.applyClientTransition(
            clientId,
            {
                reason: CampaignReason.INACTIVITY,
                source: CampaignSource.AUTOMATIC,
                status: CampaignStatus.OPEN,
            },
            removeTransition(SYSTEM_ACTOR, new Date()),
        );
    }

    /**
     * Which of `clientIds` already are recipients of an automatic campaign of
     * `reason` created at or after `since` (ever when null).
     */
    async clientsInAutomaticCampaigns(
        reason: AutomaticReason,
        clientIds: string[],
        since: Date | null,
    ): Promise<Set<string>> {
        if (clientIds.length === 0) return new Set();
        const campaignIds = await this.repository.findCampaignIds(reason, CampaignSource.AUTOMATIC, since);
        return new Set(await this.repository.findClientIdsInCampaigns(campaignIds, clientIds));
    }

    private warnSkipped(periodKey: string, skipped: SkippedRecipient[]) {
        if (skipped.length === 0) return;
        this.logger.warn(`${periodKey}: ${skipped.length} client(s) without a valid phone were not added`);
    }

    private async insertResolved(
        campaign: CampaignRecord,
        clientIds: string[],
        clients: any[],
        actor: CampaignActor,
        at: Date,
    ): Promise<{ added: number; skipped: SkippedRecipient[] }> {
        const campaignId = String(campaign._id);
        const existing = await this.repository.findRecipients(campaignId);
        const existingClients = new Set(existing.map((recipient) => String(recipient.clientId)));

        // Clients already in the campaign keep their recipient; the rest must
        // not reuse a phone the campaign already reaches.
        const { recipients, skipped } = resolveRecipients(
            clientIds.filter((clientId) => !existingClients.has(clientId)),
            clients,
            existing.map((recipient) => recipient.phone),
        );

        const added = await this.repository.insertRecipients(
            recipients.map(
                (recipient): NewRecipient => ({
                    campaignId,
                    clientId: recipient.clientId,
                    name: recipient.name,
                    phone: recipient.phone,
                    status: RecipientStatus.PENDING,
                    sentAt: null,
                    sentBy: null,
                    attempts: [{ at, by: actor, action: RecipientAction.ADDED }],
                }),
            ),
        );
        return { added, skipped };
    }

    private async transition(
        id: string,
        recipientId: string,
        canSeePayments: boolean,
        transition: RecipientTransition,
        whenGuardFails: (current: RecipientView) => RecipientView,
    ): Promise<RecipientView> {
        this.assertValidId(recipientId);
        await this.findOpenCampaign(id, canSeePayments);

        const updated = await this.repository.applyTransition(id, recipientId, transition);
        if (updated) return toRecipientView(updated);

        const current = await this.repository.findRecipient(id, recipientId);
        if (!current) {
            throw new NotFoundException(`Recipient ${recipientId} not found in campaign ${id}`);
        }
        return whenGuardFails(toRecipientView(current));
    }

    private async setStatus(id: string, status: CampaignStatus, canSeePayments: boolean): Promise<CampaignView> {
        await this.findCampaign(id, canSeePayments);
        const updated = await this.repository.updateCampaignStatus(id, status);
        if (!updated) throw new NotFoundException(`Campaign ${id} not found`);
        return this.withCounts(updated, canSeePayments);
    }

    /** A closed campaign is read-only until it is reopened: 409 otherwise. */
    private async findOpenCampaign(id: string, canSeePayments: boolean): Promise<CampaignRecord> {
        const campaign = await this.findCampaign(id, canSeePayments);
        if (campaign.status === CampaignStatus.CLOSED) {
            throw new ConflictException(CAMPAIGN_CLOSED_MESSAGE);
        }
        return campaign;
    }

    /** A payment campaign is reported as missing to whoever cannot see payments. */
    private async findCampaign(id: string, canSeePayments: boolean): Promise<CampaignRecord> {
        this.assertValidId(id);
        const campaign = await this.repository.findCampaignById(id);
        if (!campaign || (!canSeePayments && isPaymentCampaign(campaign))) {
            throw new NotFoundException(`Campaign ${id} not found`);
        }
        return campaign;
    }

    private async findClients(clientIds: string[]): Promise<any[]> {
        if (clientIds.length === 0) return [];
        return await this.clientModel.find({ _id: { $in: clientIds } }).exec();
    }

    private async withCounts(campaign: CampaignRecord, canSeePayments: boolean): Promise<CampaignView> {
        const counts = await this.countsFor([String(campaign._id)]);
        return toCampaignView(campaign, counts.get(String(campaign._id)), canSeePayments);
    }

    private async countsFor(campaignIds: string[]): Promise<Map<string, CampaignCounts>> {
        const byCampaign = new Map<string, CampaignCounts>(
            campaignIds.map((campaignId) => [campaignId, { total: 0, sent: 0, pending: 0, removed: 0 }]),
        );
        for (const row of await this.repository.countRecipientsByStatus(campaignIds)) {
            const counts = byCampaign.get(row.campaignId);
            if (!counts) continue;
            counts[row.status] += row.count;
            counts.total += row.count;
        }
        return byCampaign;
    }

    private assertValidId(id: string) {
        if (!isValidObjectId(id)) {
            throw new BadRequestException(`Invalid ID: ${id}`);
        }
    }
}
