import {
    BadRequestException,
    Body,
    Controller,
    Delete,
    Get,
    HttpCode,
    HttpStatus,
    Param,
    Patch,
    Post,
    Query,
    Req,
    Request,
    UseGuards,
} from "@nestjs/common";
import { ApiConsumes, ApiQuery, ApiTags } from "@nestjs/swagger";
import { ApiOperation, ApiResponse } from "@nestjs/swagger";
import busboy from "busboy";
import type { FastifyRequest } from "fastify";

import { Role } from "@/src/context/shared/constants/roles.constant";
import { CurrentUser } from "@/src/context/shared/guards/roles/current-user.decorator";
import { Roles } from "@/src/context/shared/guards/roles/roles.decorator";
import { RolesGuard } from "@/src/context/shared/guards/roles/roles.guard";

import { BulkSendDto } from "./dto/bulk-send.dto";
import { CreateNotificationDto } from "./dto/create-notification.dto";
import { toNotificationActor, toNotificationListFilters } from "./dto/notification-list.dto";
import { TestSendDto } from "./dto/test-send.dto";
import { UpdateNotificationDto } from "./dto/update-notification.dto";
import {
    RECENT_CONTACT_DAYS,
    UNDO_SENT_WINDOW_MINUTES,
    UNDO_WINDOW_EXPIRED_MESSAGE,
} from "./notifications.constants";
import { NotificationsService } from "./notifications.service";
import { NotificationReason, NotificationStatus } from "./schemas/notification.schema";
import { InactivityCheckService } from "./services/inactivity-check.service";

@ApiTags("notifications")
@Roles(Role.Admin, Role.Trainer)
@UseGuards(RolesGuard)
@Controller("notifications")
export class NotificationsController {
    constructor(
        private readonly notificationsService: NotificationsService,
        private readonly inactivityCheckService: InactivityCheckService,
    ) {}

    @Post()
    @ApiOperation({ summary: "Create a new notification" })
    @ApiResponse({
        status: 201,
        description: "Notification created successfully",
    })
    @ApiResponse({ status: 400, description: "Bad request" })
    async create(@Body() createNotificationDto: CreateNotificationDto) {
        return await this.notificationsService.create(createNotificationDto);
    }

    @Get()
    @ApiResponse({ status: 403, description: "Admin role required" })
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    @ApiOperation({
        summary: "Get all notifications",
        description:
            "Paginated work queue. Each item carries `clientLastContact` ({ sentAt, reason, sentByName } | null): " +
            "the most recent OTHER contact of that client, by a notification or a campaign. The admin warns when it is within " +
            `RECENT_CONTACT_DAYS (${RECENT_CONTACT_DAYS}) days. The response also carries ` +
            "`summary: { total, sent, pending }` for the applied filters.",
    })
    @ApiQuery({ name: "page", required: false, type: Number })
    @ApiQuery({ name: "limit", required: false, type: Number })
    @ApiQuery({ name: "status", required: false, enum: [...Object.values(NotificationStatus), "ALL"] })
    @ApiQuery({ name: "reason", required: false, enum: NotificationReason })
    @ApiQuery({ name: "sentBy", required: false, description: "Staff user id (sentBy.id)" })
    @ApiQuery({
        name: "from",
        required: false,
        description: "ISO 8601 date. Applies to sentAt for sent notifications and createdAt for pending ones.",
    })
    @ApiQuery({
        name: "to",
        required: false,
        description: "ISO 8601 date, inclusive. A bare day (YYYY-MM-DD) covers that whole day (UTC).",
    })
    @ApiQuery({ name: "searchQ", required: false, description: "Case-insensitive match on name" })
    @ApiResponse({
        status: 200,
        description: "Returns { data, total, page, limit, summary }",
    })
    @ApiResponse({ status: 400, description: "Invalid filter value" })
    async findAll(
        @Query("page") page: number = 1,
        @Query("limit") limit: number = 10,
        @Query("status") status?: string,
        @Query("searchQ") searchQ?: string,
        @Query("reason") reason?: string,
        @Query("sentBy") sentBy?: string,
        @Query("from") from?: string,
        @Query("to") to?: string,
    ) {
        const filters = toNotificationListFilters({ status, reason, sentBy, from, to, searchQ });
        return await this.notificationsService.findAll(Number(page), Number(limit), filters);
    }

    @Post(":id/mark-sent")
    @ApiResponse({ status: 403, description: "Admin role required" })
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: "Mark a notification as sent by the current staff user",
        description:
            "Sets status COMPLETED, sentAt=now, sentBy=current user and records a `sent` attempt. " +
            "Idempotent: an already COMPLETED notification is returned unchanged.",
    })
    @ApiResponse({ status: 200, description: "Returns the notification" })
    @ApiResponse({ status: 404, description: "Notification not found" })
    async markSent(@Param("id") id: string, @CurrentUser() user: any) {
        return await this.notificationsService.markSent(id, toNotificationActor(user));
    }

    @Post(":id/undo-sent")
    @ApiResponse({ status: 403, description: "Admin role required" })
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: "Undo a mark-sent",
        description:
            `Allowed only within ${UNDO_SENT_WINDOW_MINUTES} minutes of sentAt: reverts status to PENDING, ` +
            "clears sentAt/sentBy and records an `undone` attempt. A notification that is not sent is returned unchanged.",
    })
    @ApiResponse({ status: 200, description: "Returns the notification" })
    @ApiResponse({ status: 404, description: "Notification not found" })
    @ApiResponse({ status: 409, description: UNDO_WINDOW_EXPIRED_MESSAGE })
    async undoSent(@Param("id") id: string, @CurrentUser() user: any) {
        return await this.notificationsService.undoSent(id, toNotificationActor(user));
    }

    @Post("bulk-upload")
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    @ApiConsumes("multipart/form-data")
    @ApiOperation({ summary: "Upload CSV for bulk WhatsApp notifications" })
    @ApiResponse({ status: 202, description: "Bulk processing started" })
    @ApiResponse({ status: 400, description: "Bad request" })
    async bulkUpload(@Req() req: FastifyRequest) {
        const file = await new Promise<{
            originalname: string;
            mimetype: string;
            buffer: Buffer;
        }>((resolve, reject) => {
            const bb = busboy({ headers: req.headers });
            const chunks: Buffer[] = [];
            let filename = "";
            let mimetype = "";
            let fileReceived = false;

            bb.on("file", (_field: string, stream: NodeJS.ReadableStream, info: { filename: string; mimeType: string }) => {
                fileReceived = true;
                filename = info.filename;
                mimetype = info.mimeType;
                stream.on("data", (chunk: Buffer) => chunks.push(chunk));
                stream.on("error", reject);
            });

            bb.on("close", () => {
                if (!fileReceived) {
                    reject(new BadRequestException("No file uploaded"));
                    return;
                }
                resolve({
                    originalname: filename,
                    mimetype,
                    buffer: Buffer.concat(chunks),
                });
            });

            bb.on("error", reject);
            req.raw.pipe(bb);
        });

        return await this.notificationsService.bulkUpload(file);
    }

    @Post("bulk-send")
    @ApiOperation({
        summary: "Send a bulk WhatsApp message to selected clients (no file)",
    })
    @ApiResponse({ status: 202, description: "Bulk processing started" })
    @ApiResponse({ status: 400, description: "No reachable recipients" })
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    @HttpCode(HttpStatus.ACCEPTED)
    async bulkSend(@Body() bulkSendDto: BulkSendDto) {
        return await this.notificationsService.bulkSend(bulkSendDto);
    }

    @Post("test-send")
    @ApiOperation({
        summary: "Send the campaign body to a single phone as a test",
    })
    @ApiResponse({ status: 201, description: "Test message queued" })
    @ApiResponse({ status: 400, description: "Invalid phone" })
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    async testSend(@Body() testSendDto: TestSendDto) {
        return await this.notificationsService.testSend(testSendDto);
    }

    @Get("bulk-status/:batchId")
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    @ApiOperation({ summary: "Get bulk notification batch status" })
    @ApiResponse({
        status: 200,
        description: "Returns batch status",
    })
    @ApiResponse({ status: 404, description: "Batch not found" })
    async getBulkStatus(@Param("batchId") batchId: string) {
        return await this.notificationsService.getBulkStatus(batchId);
    }

    @Patch(":id")
    @ApiOperation({ summary: "Update a notification" })
    @ApiResponse({
        status: 200,
        description: "Notification updated successfully",
    })
    @ApiResponse({ status: 404, description: "Notification not found" })
    async update(
        @Param("id") id: string,
        @Body() updateNotificationDto: UpdateNotificationDto,
    ) {
        return await this.notificationsService.update(id, updateNotificationDto);
    }

    @Delete(":id")
    @ApiOperation({ summary: "Delete a notification" })
    @ApiResponse({
        status: 200,
        description: "Notification deleted successfully",
    })
    @ApiResponse({ status: 404, description: "Notification not found" })
    async remove(@Param("id") id: string) {
        return await this.notificationsService.remove(id);
    }

    @Post("check-inactivity")
    @ApiResponse({ status: 403, description: "Admin role required" })
    @Roles(Role.Admin)
    @UseGuards(RolesGuard)
    @ApiOperation({ summary: "Manually trigger inactivity check" })
    @ApiResponse({
        status: 200,
        description: "Inactivity check completed",
    })
    async checkInactivity() {
        return await this.inactivityCheckService.manualCheck();
    }

    @Post("delete-old")
    @ApiOperation({ summary: "Manually trigger old notifications cleanup" })
    @ApiResponse({
        status: 200,
        description: "Old notifications cleanup completed",
    })
    async deleteOldNotifications() {
        return await this.inactivityCheckService.manualDeleteOldNotifications();
    }
}