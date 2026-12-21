import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";

import { Client, ClientSchema } from "@/src/context/clients/schemas/client.schema";

import { NotificationCampaignsController } from "./notification-campaigns.controller";
import { NotificationCampaignsService } from "./notification-campaigns.service";
import { CAMPAIGN_REPOSITORY } from "./repositories/campaigns.repository";
import { MongoCampaignsRepository } from "./repositories/mongo-campaigns.repository";
import { Campaign, CampaignSchema } from "./schemas/campaign.schema";
import { CampaignRecipient, CampaignRecipientSchema } from "./schemas/campaign-recipient.schema";
import { OverduePaymentCampaignService } from "./services/overdue-payment-campaign.service";

@Module({
    imports: [
        MongooseModule.forFeature([
            { name: Campaign.name, schema: CampaignSchema },
            { name: CampaignRecipient.name, schema: CampaignRecipientSchema },
            { name: Client.name, schema: ClientSchema },
        ]),
    ],
    controllers: [NotificationCampaignsController],
    providers: [
        NotificationCampaignsService,
        OverduePaymentCampaignService,
        { provide: CAMPAIGN_REPOSITORY, useClass: MongoCampaignsRepository },
    ],
    exports: [NotificationCampaignsService],
})
export class NotificationCampaignsModule {}
