import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { isValidObjectId, Model, Types } from "mongoose";

import { Campaign, CampaignReason, CampaignSource, CampaignStatus } from "../schemas/campaign.schema";
import { CampaignRecipient, RecipientStatus } from "../schemas/campaign-recipient.schema";
import { buildCampaignListQuery, RecipientTransition } from "./campaign-queries";
import {
    CampaignListFilters,
    CampaignRecord,
    CampaignsRepository,
    NewCampaign,
    NewRecipient,
    RecipientRecord,
    RecipientStatusCount,
    SentRecipient,
} from "./campaigns.repository";

const DUPLICATE_KEY = 11000;

function toObjectIds(ids: string[]) {
    return ids.filter((id) => isValidObjectId(id)).map((id) => new Types.ObjectId(id));
}

function isDuplicateKey(error: any) {
    return error?.code === DUPLICATE_KEY || error?.writeErrors?.every((e: any) => e.code === DUPLICATE_KEY);
}

@Injectable()
export class MongoCampaignsRepository implements CampaignsRepository {
    constructor(
        @InjectModel(Campaign.name) private readonly campaignModel: Model<Campaign>,
        @InjectModel(CampaignRecipient.name) private readonly recipientModel: Model<CampaignRecipient>,
    ) {}

    async createCampaign(campaign: NewCampaign): Promise<CampaignRecord> {
        const created = await this.campaignModel.create(campaign);
        return created.toObject() as unknown as CampaignRecord;
    }

    async findOrCreateByPeriodKey(campaign: NewCampaign & { periodKey: string }): Promise<CampaignRecord> {
        try {
            return (await this.campaignModel
                .findOneAndUpdate(
                    { periodKey: campaign.periodKey },
                    { $setOnInsert: campaign },
                    { upsert: true, new: true },
                )
                .lean()
                .exec()) as unknown as CampaignRecord;
        } catch (error) {
            // Two generators racing on the same period: the other one created it.
            if (!isDuplicateKey(error)) throw error;
            return (await this.campaignModel
                .findOne({ periodKey: campaign.periodKey })
                .lean()
                .exec()) as unknown as CampaignRecord;
        }
    }

    async findCampaigns(filters: CampaignListFilters): Promise<CampaignRecord[]> {
        return (await this.campaignModel
            .find(buildCampaignListQuery(filters))
            .sort({ createdAt: -1 })
            .lean()
            .exec()) as unknown as CampaignRecord[];
    }

    async findCampaignById(id: string): Promise<CampaignRecord | null> {
        return (await this.campaignModel.findById(id).lean().exec()) as unknown as CampaignRecord | null;
    }

    async findCampaignsByIds(ids: string[]): Promise<CampaignRecord[]> {
        return (await this.campaignModel
            .find({ _id: { $in: toObjectIds(ids) } })
            .lean()
            .exec()) as unknown as CampaignRecord[];
    }

    async findCampaignIds(
        reason: CampaignReason,
        source: CampaignSource,
        createdFrom: Date | null,
    ): Promise<string[]> {
        const query: Record<string, unknown> = { reason, source };
        if (createdFrom) query.createdAt = { $gte: createdFrom };
        const ids = await this.campaignModel.find(query).distinct("_id").exec();
        return ids.map(String);
    }

    async updateCampaignStatus(id: string, status: CampaignStatus): Promise<CampaignRecord | null> {
        return (await this.campaignModel
            .findByIdAndUpdate(id, { $set: { status } }, { new: true })
            .lean()
            .exec()) as unknown as CampaignRecord | null;
    }

    async countRecipientsByStatus(campaignIds: string[]): Promise<RecipientStatusCount[]> {
        const ids = toObjectIds(campaignIds);
        if (ids.length === 0) return [];

        const groups = await this.recipientModel
            .aggregate<{ _id: { campaignId: Types.ObjectId; status: RecipientStatus }; count: number }>([
                { $match: { campaignId: { $in: ids } } },
                { $group: { _id: { campaignId: "$campaignId", status: "$status" }, count: { $sum: 1 } } },
            ])
            .exec();

        return groups.map((group) => ({
            campaignId: String(group._id.campaignId),
            status: group._id.status,
            count: group.count,
        }));
    }

    async insertRecipients(recipients: NewRecipient[]): Promise<number> {
        if (recipients.length === 0) return 0;

        const operations = recipients.map((recipient) => ({
            updateOne: {
                filter: {
                    campaignId: new Types.ObjectId(String(recipient.campaignId)),
                    clientId: new Types.ObjectId(String(recipient.clientId)),
                },
                update: {
                    $setOnInsert: {
                        ...recipient,
                        campaignId: new Types.ObjectId(String(recipient.campaignId)),
                        clientId: new Types.ObjectId(String(recipient.clientId)),
                    },
                },
                upsert: true,
            },
        }));

        try {
            const result = await this.recipientModel.bulkWrite(operations, { ordered: false });
            return result.upsertedCount;
        } catch (error: any) {
            // A concurrent append inserted the same (campaign, client) first.
            if (!isDuplicateKey(error)) throw error;
            return error.result?.upsertedCount ?? 0;
        }
    }

    async findRecipients(campaignId: string): Promise<RecipientRecord[]> {
        return (await this.recipientModel
            .find({ campaignId: new Types.ObjectId(campaignId) })
            .sort({ createdAt: 1, _id: 1 })
            .lean()
            .exec()) as unknown as RecipientRecord[];
    }

    async findRecipient(campaignId: string, recipientId: string): Promise<RecipientRecord | null> {
        return (await this.recipientModel
            .findOne({ _id: recipientId, campaignId: new Types.ObjectId(campaignId) })
            .lean()
            .exec()) as unknown as RecipientRecord | null;
    }

    async applyTransition(
        campaignId: string,
        recipientId: string,
        transition: RecipientTransition,
    ): Promise<RecipientRecord | null> {
        return (await this.recipientModel
            .findOneAndUpdate(
                { _id: recipientId, campaignId: new Types.ObjectId(campaignId), ...transition.guard },
                transition.update,
                { new: true },
            )
            .lean()
            .exec()) as unknown as RecipientRecord | null;
    }

    async applyClientTransition(
        clientId: string,
        filters: CampaignListFilters,
        transition: RecipientTransition,
    ): Promise<number> {
        const [client] = toObjectIds([clientId]);
        if (!client) return 0;

        // Starts from the client's own recipients: most accesses have none and stop here.
        const recipientQuery = { clientId: client, ...transition.guard };
        const candidates = await this.recipientModel.find(recipientQuery).distinct("campaignId").exec();
        if (candidates.length === 0) return 0;

        const campaigns = await this.campaignModel
            .find({ ...buildCampaignListQuery(filters), _id: { $in: candidates } })
            .distinct("_id")
            .exec();
        if (campaigns.length === 0) return 0;

        const result = await this.recipientModel
            .updateMany({ ...recipientQuery, campaignId: { $in: campaigns } }, transition.update)
            .exec();
        return result.modifiedCount;
    }

    async findLatestSent(clientIds: string[], perClient: number): Promise<SentRecipient[]> {
        const ids = toObjectIds(clientIds);
        if (ids.length === 0) return [];

        const groups = await this.recipientModel
            .aggregate<{ _id: Types.ObjectId; sent: any[] }>([
                { $match: { clientId: { $in: ids }, status: RecipientStatus.SENT } },
                { $sort: { sentAt: -1 } },
                {
                    $group: {
                        _id: "$clientId",
                        sent: {
                            $push: {
                                recipientId: "$_id",
                                campaignId: "$campaignId",
                                sentAt: "$sentAt",
                                sentByName: "$sentBy.name",
                            },
                        },
                    },
                },
                { $project: { sent: { $slice: ["$sent", perClient] } } },
            ])
            .exec();

        return groups.flatMap((group) =>
            group.sent.map((item) => ({
                recipientId: String(item.recipientId),
                campaignId: String(item.campaignId),
                clientId: String(group._id),
                sentAt: item.sentAt,
                sentByName: item.sentByName ?? null,
            })),
        );
    }

    async findClientIdsInCampaigns(campaignIds: string[], clientIds: string[]): Promise<string[]> {
        const campaigns = toObjectIds(campaignIds);
        const clients = toObjectIds(clientIds);
        if (campaigns.length === 0 || clients.length === 0) return [];

        const found = await this.recipientModel
            .find({ campaignId: { $in: campaigns }, clientId: { $in: clients } })
            .distinct("clientId")
            .exec();
        return found.map(String);
    }
}
