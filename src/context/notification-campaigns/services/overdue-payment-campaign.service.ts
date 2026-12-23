import { Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Cron } from "@nestjs/schedule";
import { Model } from "mongoose";

import { CAMPAIGN_TIMEZONE } from "../notification-campaigns.constants";
import {
    AppendResult,
    clientQueryForFilters,
    NotificationCampaignsService,
} from "../notification-campaigns.service";
import { CampaignReason } from "../schemas/campaign.schema";

/** Every Monday at 09:00, Montevideo time. */
export const OVERDUE_PAYMENT_CRON = "0 9 * * 1";

@Injectable()
export class OverduePaymentCampaignService {
    private readonly logger = new Logger(OverduePaymentCampaignService.name);

    constructor(
        @InjectModel("Client") private readonly clientModel: Model<any>,
        private readonly campaignsService: NotificationCampaignsService,
    ) {}

    /**
     * Builds this week's payment reminder campaign (periodKey
     * `overdue_payment:<ISO year-week>`) with the clients the bulk-send
     * `overdue` filter selects: CLIENT role, enabled, availableDays <= 0.
     * Clients without a plan are left out: availableDays starts at 0, so a new
     * client would be reminded of a payment they never owed.
     * Running it again in the same week only appends new overdue clients.
     */
    @Cron(OVERDUE_PAYMENT_CRON, { timeZone: CAMPAIGN_TIMEZONE })
    async generateWeeklyCampaign(now: Date = new Date()): Promise<AppendResult | null> {
        try {
            const clients = await this.clientModel
                .find({ ...clientQueryForFilters({ overdue: true }), planId: { $nin: [null, ""] } })
                .exec();
            const result = await this.campaignsService.appendToAutomaticCampaign(
                CampaignReason.OVERDUE_PAYMENT,
                clients,
                { now },
            );
            this.logger.log(
                `${result.campaign?.periodKey ?? "No campaign"}: ${clients.length} overdue clients, ${result.added} added, ${result.skipped.length} skipped`,
            );
            return result;
        } catch (error) {
            this.logger.error("Error generating the overdue payment campaign", {
                error: error instanceof Error ? error.message : String(error),
            });
            return null;
        }
    }
}
