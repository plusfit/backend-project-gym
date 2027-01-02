import {
    BadRequestException,
    ConflictException,
    HttpException,
    HttpStatus,
    Inject,
    Injectable,
    NotFoundException,
} from "@nestjs/common";
import { ConfigService } from "@nestjs/config";
import { InjectModel } from "@nestjs/mongoose";
import axios from "axios";
import FormData from "form-data";
import { isValidObjectId, Model } from "mongoose";

import {
    CampaignContact,
    NotificationCampaignsService,
} from "@/src/context/notification-campaigns/notification-campaigns.service";
import { CampaignReason } from "@/src/context/notification-campaigns/schemas/campaign.schema";
import { parseCsvRecords } from "@/src/context/shared/utils/csv.utils";
import {
    interpolateName,
    NAME_TOKEN,
    normalizeWhatsAppMessage,
    toUruguayE164,
} from "@/src/context/shared/utils/whatsapp-message.utils";

import { BulkSendDto, BulkSendResponse } from "./dto/bulk-send.dto";
import { BulkStatusResponseDto } from "./dto/bulk-status.dto";
import { BulkUploadResponseDto } from "./dto/bulk-upload.dto";
import { CreateNotificationDto } from "./dto/create-notification.dto";
import {
    ClientLastContact,
    CONTACT_REASON_LABELS,
    NotificationListItem,
    NotificationListResponse,
} from "./dto/notification-list.dto";
import { TestSendDto, TestSendResponse } from "./dto/test-send.dto";
import { UpdateNotificationDto } from "./dto/update-notification.dto";
import {
    UNDO_SENT_WINDOW_MINUTES,
    UNDO_WINDOW_EXPIRED_MESSAGE,
} from "./notifications.constants";
import { resolveRecipients } from "./recipient-resolution";
import {
    NOTIFICATION_REPOSITORY,
    NotificationListFilters,
    SentContact,
} from "./repositories/notifications.repository";
import {
    Notification,
    NotificationActor,
    NotificationStatus,
} from "./schemas/notification.schema";

interface CsvRow {
    to: string;
    message: string;
}

export interface UploadedCsvFile {
    originalname: string;
    mimetype: string;
    buffer: Buffer;
}

function clientIdOf(notification: Notification): string | null {
    const clientId: any = notification.clientId;
    if (!clientId) {
        return null;
    }
    // populate() swaps the id for the client document.
    return String(clientId._id ?? clientId);
}

function toLastContact(contact: SentContact): ClientLastContact {
    return {
        sentAt: contact.sentAt,
        reason: contact.reason,
        sentByName: contact.sentByName,
    };
}

function toCampaignLastContact({ sentAt, sentByName, campaign }: CampaignContact): ClientLastContact {
    return {
        sentAt,
        reason: CONTACT_REASON_LABELS[campaign?.reason ?? CampaignReason.OTHER],
        sentByName,
    };
}

/** The most recent contact among an old notification and a campaign send. */
function latestContact(
    notification: SentContact | undefined,
    campaign: CampaignContact | undefined,
): ClientLastContact | null {
    if (campaign && (!notification || campaign.sentAt > notification.sentAt)) {
        return toCampaignLastContact(campaign);
    }
    return notification ? toLastContact(notification) : null;
}

@Injectable()
export class NotificationsService {
    constructor(
        @Inject(NOTIFICATION_REPOSITORY)
        private readonly notificationRepository: any,
        private readonly configService: ConfigService,
        @InjectModel("Client")
        private readonly clientModel: Model<any>,
        private readonly campaignsService: NotificationCampaignsService,
    ) {}

    /**
     * Sends one message to a list of selected clients without any file.
     *
     * This owns the whole resolution step: ids come from the dashboard, phones
     * come from the database. Clients that cannot be reached are dropped and
     * reported by name — the notifications service rejects an entire batch on
     * the first unusable phone, so one bad record would otherwise kill the
     * whole campaign.
     */
    async bulkSend(dto: BulkSendDto): Promise<BulkSendResponse> {
        const { url, apiKey } = this.requireNotificationsServiceConfig();

        const clients = await this.clientModel
            .find({ _id: { $in: dto.clientIds } })
            .exec();
        const { recipients, skipped } = resolveRecipients(dto.clientIds, clients);

        if (recipients.length === 0) {
            throw new BadRequestException(
                "No reachable recipients: every selected client is missing a valid phone",
            );
        }

        // {nombre} switches the payload to per-recipient items with the name
        // already interpolated: the notifications service only knows phones,
        // so names can never be resolved further downstream than here.
        const template = normalizeWhatsAppMessage(dto.message);
        const payload = template.includes(NAME_TOKEN)
            ? {
                  items: recipients.map(({ phone, name }) => ({
                      to: phone,
                      message: interpolateName(template, name),
                  })),
              }
            : { to: recipients.map(({ phone }) => phone), message: template };

        try {
            const response = await axios.post(`${url}/notifications/bulk-direct`, payload, {
                headers: { "X-Api-Key": apiKey },
                timeout: 30000,
            });

            return {
                batchId: response.data.batchId,
                total: response.data.total,
                requested: dto.clientIds.length,
                skipped,
            };
        } catch (error: any) {
            throw this.toProxyException(error, "Error enqueuing bulk send");
        }
    }

    /**
     * Sends the campaign body to one phone — the admin's — through the
     * individual send endpoint. Same normalization as the real bulk, so what
     * arrives on the test handset is byte-for-byte what clients would get.
     */
    async testSend(dto: TestSendDto): Promise<TestSendResponse> {
        const { url, apiKey } = this.requireNotificationsServiceConfig();

        const phone = toUruguayE164(dto.phone);
        if (!phone) {
            throw new BadRequestException(
                "Invalid phone: expected an Uruguayan mobile number (e.g. 099123456)",
            );
        }

        try {
            const response = await axios.post(
                `${url}/notifications/send`,
                {
                    channel: "whatsapp",
                    to: phone,
                    message: normalizeWhatsAppMessage(dto.message),
                },
                { headers: { "X-Api-Key": apiKey }, timeout: 15000 },
            );

            return {
                jobId: response.data.jobId,
                status: response.data.status,
                scheduledFor: response.data.scheduledFor,
            };
        } catch (error: any) {
            throw this.toProxyException(error, "Error sending test message");
        }
    }

    private requireNotificationsServiceConfig() {
        const url = this.configService.get<string>("NOTIFICATIONS_SERVICE_URL");
        const apiKey = this.configService.get<string>("NOTIFICATIONS_SERVICE_API_KEY");

        if (!url || !apiKey) {
            throw new HttpException(
                "Notifications service not configured",
                HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }

        return { url, apiKey };
    }

    /**
     * Keeps the reason the notifications service gave us. axios replaces it
     * with a generic "Request failed with status code 401", which is what made
     * an api key scope mismatch undiagnosable from the dashboard.
     */
    private toProxyException(error: any, fallback: string) {
        const message = error.response?.data?.message || error.message || fallback;

        return new HttpException(
            message,
            error.response?.status || HttpStatus.INTERNAL_SERVER_ERROR,
        );
    }

    private parseCSV(buffer: Buffer): CsvRow[] {
        // Quote-aware on purpose: a WhatsApp message keeps its line breaks
        // inside one quoted field, so splitting on every "\n" would read the
        // second line of a message as a row with no comma and reject the file.
        const records = parseCsvRecords(buffer.toString("utf-8"));

        if (records.length === 0) {
            throw new BadRequestException("File is empty");
        }

        const header = records[0].map((column) => column.trim().toLowerCase());
        const toIndex = header.indexOf("to");
        const messageIndex = header.indexOf("message");

        if (toIndex === -1 || messageIndex === -1) {
            throw new BadRequestException(
                `Missing required column. CSV must have 'to' and 'message' columns. Found: ${header.join(",")}`,
            );
        }

        return records.slice(1).map((record, index) => {
            const to = (record[toIndex] ?? "").trim();
            // The message keeps its own whitespace: it is the body that ships.
            const message = record[messageIndex] ?? "";

            if (!to || !message.trim()) {
                throw new BadRequestException(
                    `Invalid row ${index + 1}: expected a phone and a message`,
                );
            }

            return { to, message };
        });
    }

    private validatePhoneNumber(phone: string): boolean {
        const e164Regex = /^\+598\d{8}$/;
        return e164Regex.test(phone);
    }

    async bulkUpload(file: UploadedCsvFile): Promise<BulkUploadResponseDto> {
        if (!file) {
            throw new BadRequestException("No file uploaded");
        }

        if (!file.originalname.endsWith(".csv") && file.mimetype !== "text/csv") {
            throw new BadRequestException("Only CSV files are allowed");
        }

        const rows = this.parseCSV(file.buffer);

        if (rows.length === 0) {
            throw new BadRequestException("CSV has no data rows");
        }

        if (rows.length > 1000) {
            throw new BadRequestException("CSV exceeds 1000 row limit");
        }

        const invalidRows: string[] = [];
        rows.forEach((row, index) => {
            if (!this.validatePhoneNumber(row.to)) {
                invalidRows.push(`row ${index + 2}: ${row.to}`);
            }
        });

        if (invalidRows.length > 0) {
            throw new BadRequestException(
                `Invalid phone format. Numbers must be E.164 format (+598XXXXXXXX). Invalid rows: ${invalidRows.slice(0, 5).join(", ")}${invalidRows.length > 5 ? "..." : ""}`,
            );
        }

        const notificationsServiceUrl = this.configService.get<string>("NOTIFICATIONS_SERVICE_URL");
        const apiKey = this.configService.get<string>("NOTIFICATIONS_SERVICE_API_KEY");

        if (!notificationsServiceUrl || !apiKey) {
            throw new HttpException(
                "Notifications service not configured",
                HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }

        try {
            const form = new FormData();
            form.append("file", file.buffer, {
                filename: file.originalname,
                contentType: file.mimetype || "text/csv",
            });

            const response = await axios.post(
                `${notificationsServiceUrl}/notifications/bulk`,
                form,
                {
                    headers: {
                        "X-Api-Key": apiKey,
                        ...form.getHeaders(),
                    },
                    timeout: 30000,
                    maxBodyLength: Infinity,
                    maxContentLength: Infinity,
                },
            );

            return {
                batchId: response.data.batchId,
                total: response.data.total,
            };
        } catch (error: any) {
            const message =
                error.response?.data?.message ||
                error.message ||
                "Error proxying to notifications service";
            throw new HttpException(
                message,
                error.response?.status || HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }
    }

    async getBulkStatus(batchId: string): Promise<BulkStatusResponseDto> {
        const notificationsServiceUrl = this.configService.get<string>(
            "NOTIFICATIONS_SERVICE_URL",
        );
        const apiKey = this.configService.get<string>("NOTIFICATIONS_SERVICE_API_KEY");

        if (!notificationsServiceUrl || !apiKey) {
            throw new HttpException(
                "Notifications service not configured",
                HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }

        try {
            const response = await axios.get(
                `${notificationsServiceUrl}/notifications/batches/${batchId}`,
                {
                    headers: {
                        "X-Api-Key": apiKey,
                    },
                    timeout: 10000,
                },
            );

            const batch = response.data;
            return {
                batchId: batch._id || batchId,
                status: batch.status?.toLowerCase() || "pending",
                totalRows: batch.totalRows || batch.total || 0,
                processedRows: batch.processedRows || 0,
                successCount: batch.successCount || 0,
                failureCount: batch.failureCount || 0,
            };
        } catch (error: any) {
            if (error.response?.status === 404) {
                throw new NotFoundException("Batch not found");
            }
            const message =
                error.response?.data?.message ||
                error.message ||
                "Error fetching batch status";
            throw new HttpException(
                message,
                error.response?.status || HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }
    }

    async create(createNotificationDto: CreateNotificationDto): Promise<Notification> {
        try {
            const notification = await this.notificationRepository.create(
                createNotificationDto,
            );
            return notification;
        } catch (error: any) {
            throw new HttpException(
                error.message || "Error creating notification",
                error.status || HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }
    }

    async findAll(
        page: number,
        limit: number,
        filters: NotificationListFilters = {},
    ): Promise<NotificationListResponse> {
        try {
            const offset = (page - 1) * limit;
            const [notifications, summary] = await Promise.all([
                this.notificationRepository.findAll(offset, limit, filters),
                this.notificationRepository.summarize(filters),
            ]);
            const data = await this.withClientLastContact(notifications);
            return { data, total: summary.total, page, limit, summary };
        } catch (error: any) {
            throw new HttpException(
                error.message || "Error fetching notifications",
                error.status || HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }
    }

    /**
     * Records that staff sent this notification by hand. Idempotent: a
     * notification that is already COMPLETED comes back unchanged, so a double
     * tap neither moves sentAt nor adds a second attempt.
     */
    async markSent(id: string, actor: NotificationActor): Promise<Notification> {
        this.assertValidId(id);

        const updated = await this.notificationRepository.markSent(id, actor, new Date());
        if (updated) {
            return updated;
        }

        return await this.findExisting(id);
    }

    /**
     * Reverts a mark-sent made less than UNDO_SENT_WINDOW_MINUTES ago. A
     * notification that is not sent comes back unchanged; one sent earlier,
     * or a legacy COMPLETED record without sentAt, is refused with 409.
     */
    async undoSent(id: string, actor: NotificationActor): Promise<Notification> {
        this.assertValidId(id);

        const now = new Date();
        const sentAfter = new Date(now.getTime() - UNDO_SENT_WINDOW_MINUTES * 60_000);
        const updated = await this.notificationRepository.undoSent(id, actor, now, sentAfter);
        if (updated) {
            return updated;
        }

        const existing = await this.findExisting(id);
        if (existing.status !== NotificationStatus.COMPLETED) {
            return existing;
        }

        throw new ConflictException(UNDO_WINDOW_EXPIRED_MESSAGE);
    }

    /**
     * Most recent contact of a client, by a campaign or an old notification;
     * null when there was none. Without `canSeePayments` the sends of payment
     * campaigns are skipped.
     */
    async getClientLastContact(clientId: string, canSeePayments: boolean): Promise<ClientLastContact | null> {
        this.assertValidId(clientId);

        const [[notification], [campaign]] = await Promise.all([
            this.notificationRepository.findLatestSentContacts([clientId], 1),
            this.campaignsService.findLatestContacts([clientId], canSeePayments),
        ]);
        return latestContact(notification, campaign);
    }

    /**
     * Adds to each notification the most recent OTHER contact of its client,
     * by a campaign or an old notification. Two notifications per client are
     * enough: when the newest is the item itself, the second one is the answer.
     * The list is Admin only, so payment campaigns count.
     */
    private async withClientLastContact(
        notifications: Notification[],
    ): Promise<NotificationListItem[]> {
        const clientIds = [
            ...new Set(notifications.map((notification) => clientIdOf(notification)).filter(Boolean)),
        ] as string[];
        const [contacts, campaignContacts]: [SentContact[], CampaignContact[]] =
            clientIds.length > 0
                ? await Promise.all([
                      this.notificationRepository.findLatestSentContacts(clientIds, 2),
                      this.campaignsService.findLatestContacts(clientIds, true),
                  ])
                : [[], []];

        const byClient = new Map<string, SentContact[]>();
        for (const contact of contacts) {
            const list = byClient.get(contact.clientId) ?? [];
            list.push(contact);
            byClient.set(contact.clientId, list);
        }

        return notifications.map((notification) => {
            const plain: any =
                typeof (notification as any).toObject === "function"
                    ? (notification as any).toObject()
                    : { ...notification };
            const ownId = String(plain._id);
            const clientId = clientIdOf(notification);
            const other = (byClient.get(clientId ?? "") ?? []).find(
                (contact) => contact.notificationId !== ownId,
            );
            const campaign = campaignContacts.find((contact) => contact.clientId === clientId);

            return { ...plain, clientLastContact: latestContact(other, campaign) };
        });
    }

    private async findExisting(id: string): Promise<Notification> {
        const existing = await this.notificationRepository.findById(id);
        if (!existing) {
            throw new NotFoundException(`Notification with ID ${id} not found`);
        }
        return existing;
    }

    private assertValidId(id: string) {
        if (!isValidObjectId(id)) {
            throw new BadRequestException(`Invalid ID: ${id}`);
        }
    }

    async findAllWithoutPagination(status?: string): Promise<Notification[]> {
        try {
            return await this.notificationRepository.findAllWithoutPagination(status);
        } catch (error: any) {
            throw new HttpException(
                error.message || "Error fetching notifications",
                error.status || HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }
    }

    async update(
        id: string,
        updateNotificationDto: UpdateNotificationDto,
    ): Promise<Notification> {
        try {
            const notification = await this.notificationRepository.update(
                id,
                updateNotificationDto,
            );

            if (!notification) {
                throw new NotFoundException(`Notification with ID ${id} not found`);
            }

            return notification;
        } catch (error: any) {
            if (error instanceof NotFoundException) {
                throw error;
            }
            throw new HttpException(
                error.message || "Error updating notification",
                error.status || HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }
    }

    async remove(id: string): Promise<{ message: string }> {
        try {
            const notification = await this.notificationRepository.delete(id);

            if (!notification) {
                throw new NotFoundException(`Notification with ID ${id} not found`);
            }

            return { message: "Notification deleted successfully" };
        } catch (error: any) {
            if (error instanceof NotFoundException) {
                throw error;
            }
            throw new HttpException(
                error.message || "Error deleting notification",
                error.status || HttpStatus.INTERNAL_SERVER_ERROR,
            );
        }
    }

    async removeByClientId(clientId: string): Promise<boolean> {
        try {
            const notification = await this.notificationRepository.deleteByClientId(clientId);

            if (!notification) {
                return false;
            }
            return true;
        } catch (error: any) {
            console.log(error);
            return false;
        }
    }
}