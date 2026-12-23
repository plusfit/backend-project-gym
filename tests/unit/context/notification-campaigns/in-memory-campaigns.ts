import sift from "sift";

import { NotificationCampaignsService } from "../../../../src/context/notification-campaigns/notification-campaigns.service";
import { buildCampaignListQuery, RecipientTransition } from "../../../../src/context/notification-campaigns/repositories/campaign-queries";
import {
  CampaignListFilters,
  CampaignRecord,
  CampaignsRepository,
  NewCampaign,
  NewRecipient,
  RecipientRecord,
  RecipientStatusCount,
  SentRecipient,
} from "../../../../src/context/notification-campaigns/repositories/campaigns.repository";
import {
  CampaignReason,
  CampaignSource,
  CampaignStatus,
} from "../../../../src/context/notification-campaigns/schemas/campaign.schema";
import { RecipientStatus } from "../../../../src/context/notification-campaigns/schemas/campaign-recipient.schema";

let sequence = 0;
export function nextId(prefix = "64c") {
  sequence += 1;
  return `${prefix}${String(sequence).padStart(24 - prefix.length, "0")}`;
}

const clone = <T>(value: T): T => structuredClone(value);

/**
 * In-memory repository. Reads and guarded updates evaluate the very query
 * objects the Mongo repository sends (via sift, the matcher mongoose uses).
 */
export class InMemoryCampaignsRepository implements CampaignsRepository {
  readonly campaigns: CampaignRecord[] = [];
  readonly recipients: (RecipientRecord & { createdAt: Date })[] = [];

  async createCampaign(campaign: NewCampaign) {
    const row = { ...clone(campaign), _id: nextId(), createdAt: new Date() };
    this.campaigns.push(row);
    return clone(row);
  }

  async findOrCreateByPeriodKey(campaign: NewCampaign & { periodKey: string }) {
    const existing = this.campaigns.find((row) => row.periodKey === campaign.periodKey);
    return existing ? clone(existing) : this.createCampaign(campaign);
  }

  async findCampaigns(filters: CampaignListFilters) {
    return this.campaigns
      .filter(sift(buildCampaignListQuery(filters)))
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .map(clone);
  }

  async findCampaignById(id: string) {
    const row = this.campaigns.find((campaign) => campaign._id === id);
    return row ? clone(row) : null;
  }

  async findCampaignsByIds(ids: string[]) {
    return this.campaigns.filter((campaign) => ids.includes(campaign._id)).map(clone);
  }

  async findCampaignIds(reason: CampaignReason, source: CampaignSource, createdFrom: Date | null) {
    return this.campaigns
      .filter((c) => c.reason === reason && c.source === source && (!createdFrom || c.createdAt >= createdFrom))
      .map((c) => c._id);
  }

  async updateCampaignStatus(id: string, status: CampaignStatus) {
    const row = this.campaigns.find((campaign) => campaign._id === id);
    if (!row) return null;
    row.status = status;
    return clone(row);
  }

  async countRecipientsByStatus(campaignIds: string[]): Promise<RecipientStatusCount[]> {
    const counts = new Map<string, RecipientStatusCount>();
    for (const row of this.recipients.filter((r) => campaignIds.includes(r.campaignId))) {
      const key = `${row.campaignId}:${row.status}`;
      const entry = counts.get(key) ?? { campaignId: row.campaignId, status: row.status, count: 0 };
      entry.count += 1;
      counts.set(key, entry);
    }
    return [...counts.values()];
  }

  async insertRecipients(recipients: NewRecipient[]) {
    let inserted = 0;
    for (const recipient of recipients) {
      const exists = this.recipients.some(
        (row) => row.campaignId === recipient.campaignId && row.clientId === recipient.clientId,
      );
      if (exists) continue;
      this.recipients.push({ ...clone(recipient), _id: nextId("64d"), createdAt: new Date() });
      inserted += 1;
    }
    return inserted;
  }

  async findRecipients(campaignId: string) {
    return this.recipients.filter((row) => row.campaignId === campaignId).map(clone);
  }

  async findRecipient(campaignId: string, recipientId: string) {
    const row = this.recipients.find((r) => r.campaignId === campaignId && r._id === recipientId);
    return row ? clone(row) : null;
  }

  async applyTransition(campaignId: string, recipientId: string, transition: RecipientTransition) {
    const row = this.recipients.find(
      (r) => r.campaignId === campaignId && r._id === recipientId && sift(transition.guard)(r),
    );
    if (!row) return null;
    Object.assign(row, clone(transition.update.$set));
    row.attempts.push(clone(transition.update.$push.attempts) as any);
    return clone(row);
  }

  async applyClientTransition(clientId: string, filters: CampaignListFilters, transition: RecipientTransition) {
    const campaignIds = (await this.findCampaigns(filters)).map((campaign) => campaign._id);
    const rows = this.recipients.filter(
      (r) => r.clientId === clientId && campaignIds.includes(r.campaignId) && sift(transition.guard)(r),
    );
    for (const row of rows) await this.applyTransition(row.campaignId, row._id, transition);
    return rows.length;
  }

  async findLatestSent(clientIds: string[], perClient: number): Promise<SentRecipient[]> {
    return clientIds.flatMap((clientId) =>
      this.recipients
        .filter((row) => row.clientId === clientId && row.status === RecipientStatus.SENT)
        .sort((a, b) => (b.sentAt as Date).getTime() - (a.sentAt as Date).getTime())
        .slice(0, perClient)
        .map((row) => ({
          recipientId: row._id,
          campaignId: row.campaignId,
          clientId: row.clientId,
          sentAt: row.sentAt as Date,
          sentByName: row.sentBy?.name ?? null,
        })),
    );
  }

  async findClientIdsInCampaigns(campaignIds: string[], clientIds: string[]) {
    return [
      ...new Set(
        this.recipients
          .filter((row) => campaignIds.includes(row.campaignId) && clientIds.includes(row.clientId))
          .map((row) => row.clientId),
      ),
    ];
  }
}

/** Client model double: find(query), awaited or .exec()'d, evaluates the real Mongo query with sift. */
export class FakeClientModel {
  readonly queries: any[] = [];
  constructor(readonly clients: any[] = []) {}

  find(query: any) {
    this.queries.push(query);
    const rows = this.clients.filter(sift(query));
    const exec = async () => rows.map(clone);
    return { exec, then: (resolve: any, reject: any) => exec().then(resolve, reject) };
  }
}

export interface ClientOverrides {
  _id?: string;
  name?: string;
  email?: string;
  phone?: string | null;
  role?: string;
  disabled?: boolean;
  availableDays?: number;
  planId?: string;
  CI?: string;
  [key: string]: any;
}

export function client(overrides: ClientOverrides = {}) {
  const { _id, name, email, phone, role, disabled, availableDays, planId, CI, ...rest } = overrides;
  return {
    _id: _id ?? nextId("64b"),
    email: email ?? `client${sequence}@mail.com`,
    role: role ?? "User",
    disabled: disabled ?? false,
    availableDays: availableDays ?? 10,
    planId: planId ?? "plan-1",
    userInfo: {
      name: name ?? "Cliente",
      phone: phone === undefined ? "099123456" : phone,
      CI: CI ?? "1234567",
    },
    ...rest,
  };
}

export function setup(clients: any[] = []) {
  const repository = new InMemoryCampaignsRepository();
  const clientModel = new FakeClientModel(clients);
  const service = new NotificationCampaignsService(repository, clientModel as never);
  return { repository, clientModel, service };
}
