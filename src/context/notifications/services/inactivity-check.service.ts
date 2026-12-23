import { Inject, Injectable, Logger } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Cron, CronExpression } from "@nestjs/schedule";
import { Model } from "mongoose";

import { ClientDocument } from "@/src/context/clients/schemas/client.schema";
import {
    AutomaticReason,
    NotificationCampaignsService,
} from "@/src/context/notification-campaigns/notification-campaigns.service";
import { CampaignReason } from "@/src/context/notification-campaigns/schemas/campaign.schema";

import { NotificationsService } from "../notifications.service";
import { NOTIFICATION_REPOSITORY } from "../repositories/notifications.repository";
import { NotificationReason } from "../schemas/notification.schema";

const DAY_MS = 24 * 60 * 60 * 1000;

export interface GeneratorResult {
    /** Clients that met the rule. */
    found: number;
    /** Clients appended to today's campaign. */
    added: number;
    errors: number;
}

/**
 * Daily generators of the automatic campaigns. Each one keeps the selection
 * and "already contacted" rules the loose notifications had, but appends the
 * clients to that reason's campaign of the day instead of creating a
 * Notification. Legacy notifications are read for those rules, never written.
 */
@Injectable()
export class InactivityCheckService {
    private readonly logger = new Logger(InactivityCheckService.name);

    constructor(
        @InjectModel("Client")
        private readonly clientModel: Model<ClientDocument>,
        private readonly notificationsService: NotificationsService,
        @Inject(NOTIFICATION_REPOSITORY)
        private readonly notificationRepository: any,
        private readonly campaignsService: NotificationCampaignsService,
    ) { }

    /**
     * Runs daily at 01:00 Montevideo time: inactivity, then birthdays, then
     * clients registered yesterday.
     */
    @Cron(CronExpression.EVERY_DAY_AT_1AM, {
        timeZone: "America/Montevideo",
    })
    async checkInactiveClients(now: Date = new Date()): Promise<void> {
        try {
            await this.checkInactivity(now);
            await this.checkBirthdays(now);
            await this.checkFirstTimeClients(now);
        } catch (error) {
            this.logger.error("Error during inactivity check", {
                error: error instanceof Error ? error.message : String(error),
                stack: error instanceof Error ? error.stack : undefined,
            });
        }
    }

    /**
     * Manual method to check inactive clients - useful for testing or manual operations.
     * `notificationsCreated` counts the clients appended to today's inactivity campaign.
     */
    async manualCheck(now: Date = new Date()): Promise<{
        inactiveClientsFound: number;
        notificationsCreated: number;
        errors: number;
    }> {
        this.logger.log("Manual inactivity check triggered");
        const result = await this.checkInactivity(now);
        return {
            inactiveClientsFound: result.found,
            notificationsCreated: result.added,
            errors: result.errors,
        };
    }

    /** Clients without access for a week, unless contacted for inactivity in the last two weeks. */
    async checkInactivity(now: Date = new Date()): Promise<GeneratorResult> {
        const oneWeekAgo = new Date(now.getTime() - 7 * DAY_MS);
        const twoWeeksAgo = new Date(now.getTime() - 14 * DAY_MS);

        const clients = await this.clientModel.find({
            lastAccess: { $lt: oneWeekAgo },
            disabled: { $ne: true },
        });

        return this.append(CampaignReason.INACTIVITY, NotificationReason.INACTIVITY, clients, twoWeeksAgo, now);
    }

    /** Clients whose birthday is today, once per calendar year. */
    async checkBirthdays(now: Date = new Date()): Promise<GeneratorResult> {
        const currentMonth = now.getMonth() + 1;
        const currentDay = now.getDate();

        const clientsWithBirthday = await this.clientModel.find({
            "userInfo.dateBirthday": { $exists: true, $ne: null },
            disabled: { $ne: true },
        });

        const birthdayClients = clientsWithBirthday.filter((client) => {
            if (!client.userInfo?.dateBirthday) return false;
            const birthday = new Date(client.userInfo.dateBirthday);
            return birthday.getMonth() + 1 === currentMonth && birthday.getDate() === currentDay;
        });

        const startOfYear = new Date(now.getFullYear(), 0, 1);
        return this.append(CampaignReason.BIRTHDAY, NotificationReason.BIRTHDAY, birthdayClients, startOfYear, now);
    }

    /** Clients registered yesterday, once ever. */
    async checkFirstTimeClients(now: Date = new Date()): Promise<GeneratorResult> {
        const yesterdayStart = new Date(now);
        yesterdayStart.setDate(yesterdayStart.getDate() - 1);
        yesterdayStart.setHours(0, 0, 0, 0);

        const yesterdayEnd = new Date(now);
        yesterdayEnd.setDate(yesterdayEnd.getDate() - 1);
        yesterdayEnd.setHours(23, 59, 59, 999);

        const newClients = await this.clientModel.find({
            createdAt: { $gte: yesterdayStart, $lte: yesterdayEnd },
            disabled: { $ne: true },
        });

        return this.append(CampaignReason.FIRST_TIME, NotificationReason.FIRST_TIME, newClients, null, now);
    }

    /**
     * Appends the clients not already contacted for `reason` since `since`
     * (ever when null), looking at both automatic campaigns and legacy
     * notifications, to the campaign of the day.
     */
    private async append(
        reason: AutomaticReason,
        legacyReason: NotificationReason,
        clients: any[],
        since: Date | null,
        now: Date,
    ): Promise<GeneratorResult> {
        const clientIds = clients.map((client) => String(client._id));

        try {
            const [inCampaigns, inLegacy] = await Promise.all([
                this.campaignsService.clientsInAutomaticCampaigns(reason, clientIds, since),
                clientIds.length > 0
                    ? this.notificationRepository.findClientIdsWithReason(legacyReason, clientIds, since)
                    : Promise.resolve([]),
            ]);
            const alreadyContacted = new Set<string>([...inCampaigns, ...inLegacy]);
            const candidates = clients.filter((client) => !alreadyContacted.has(String(client._id)));

            if (candidates.length === 0) {
                this.logger.log(`${reason}: ${clients.length} clients found, none to add`);
                return { found: clients.length, added: 0, errors: 0 };
            }

            const result = await this.campaignsService.appendToAutomaticCampaign(reason, candidates, { now });
            this.logger.log(
                `${result.campaign?.periodKey ?? `${reason} (no campaign)`}: ${clients.length} clients found, ${result.added} added, ${result.skipped.length} without a valid phone`,
            );
            return { found: clients.length, added: result.added, errors: 0 };
        } catch (error) {
            this.logger.error(`Error appending clients to the ${reason} campaign`, {
                error: error instanceof Error ? error.message : String(error),
                stack: error instanceof Error ? error.stack : undefined,
            });
            return { found: clients.length, added: 0, errors: clients.length };
        }
    }

    /**
     * Cron job that runs daily at 02:00 AM Montevideo time to delete old notifications
     * Deletes notifications older than 2 weeks
     * Timezone: America/Montevideo (UTC-3)
     */
    @Cron(CronExpression.EVERY_DAY_AT_MIDNIGHT, {
        timeZone: "America/Montevideo",
    })
    async deleteOldNotifications(): Promise<void> {
        try {
            const now = new Date();
            const montevideoTime = now.toLocaleString("es-UY", {
                timeZone: "America/Montevideo",
                dateStyle: "full",
                timeStyle: "long",
            });

            this.logger.log(
                `Starting old notifications cleanup at ${montevideoTime}...`,
            );

            const twoWeeksAgo = new Date();
            twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14);

            // Get all notifications older than 2 weeks
            const oldNotifications = await this.notificationsService.findAllWithoutPagination();
            const notificationsToDelete = oldNotifications.filter(
                (notification: any) => new Date(notification.createdAt) < twoWeeksAgo
            );

            let deletedCount = 0;
            let errors = 0;

            for (const notification of notificationsToDelete) {
                try {
                    const notificationId = (notification._id as any).toString();
                    await this.notificationsService.remove(notificationId);
                    deletedCount++;
                } catch (error) {
                    errors++;
                    this.logger.error(
                        `Error deleting notification ${notification._id}`,
                        {
                            error: error instanceof Error ? error.message : String(error),
                            stack: error instanceof Error ? error.stack : undefined,
                        },
                    );
                }
            }

            this.logger.log(
                `Old notifications cleanup completed: ${notificationsToDelete.length} notifications found, ${deletedCount} deleted, ${errors} errors`,
            );
        } catch (error) {
            this.logger.error("Error during old notifications cleanup", {
                error: error instanceof Error ? error.message : String(error),
                stack: error instanceof Error ? error.stack : undefined,
            });
        }
    }


    /**
     * Manual method to delete old notifications - useful for testing or manual operations
     */
    async manualDeleteOldNotifications(): Promise<{
        oldNotificationsFound: number;
        deletedCount: number;
        errors: number;
    }> {
        try {
            this.logger.log("Manual old notifications cleanup triggered");

            const twoWeeksAgo = new Date();
            twoWeeksAgo.setDate(twoWeeksAgo.getDate() - 14);

            const oldNotifications = await this.notificationsService.findAllWithoutPagination();
            const notificationsToDelete = oldNotifications.filter(
                (notification: any) => new Date(notification.createdAt) < twoWeeksAgo
            );

            let deletedCount = 0;
            let errors = 0;

            for (const notification of notificationsToDelete) {
                try {
                    const notificationId = (notification._id as any).toString();
                    await this.notificationsService.remove(notificationId);
                    deletedCount++;
                } catch (error) {
                    errors++;
                    this.logger.error(
                        `Error deleting notification ${(notification._id as any).toString()}`,
                        error,
                    );
                }
            }

            this.logger.log(
                `Manual cleanup completed: ${notificationsToDelete.length} old notifications, ${deletedCount} deleted`,
            );

            return {
                oldNotificationsFound: notificationsToDelete.length,
                deletedCount,
                errors,
            };
        } catch (error) {
            this.logger.error("Error during manual old notifications cleanup", error);
            throw error;
        }
    }
}
