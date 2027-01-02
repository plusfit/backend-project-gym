import { Body, Controller, Get, HttpCode, HttpStatus, Param, Post, Query, UseGuards } from "@nestjs/common";
import { ApiBody, ApiForbiddenResponse, ApiOperation, ApiQuery, ApiResponse, ApiTags } from "@nestjs/swagger";

import { toNotificationActor } from "@/src/context/notifications/dto/notification-list.dto";
import { Role } from "@/src/context/shared/constants/roles.constant";
import { CurrentUser } from "@/src/context/shared/guards/roles/current-user.decorator";
import { Roles } from "@/src/context/shared/guards/roles/roles.decorator";
import { RolesGuard } from "@/src/context/shared/guards/roles/roles.guard";

import { AddRecipientsDto, CreateCampaignDto } from "./dto/create-campaign.dto";
import {
    RECENT_CONTACT_DAYS,
    UNDO_SENT_WINDOW_MINUTES,
    UNDO_WINDOW_EXPIRED_MESSAGE,
} from "./notification-campaigns.constants";
import { NotificationCampaignsService } from "./notification-campaigns.service";
import { CampaignReason, CampaignSource, CampaignStatus } from "./schemas/campaign.schema";

const SKIPPED_DESCRIPTION =
    "`skipped`: [{ clientId, name, reason }] with reason not_found | no_phone | invalid_phone | duplicate_phone, " +
    "same as bulk-send. Skipped clients are not added.";

/** Payment status is for the Admin only, like prices and income. */
function canSeePayments(user: { role?: string } | undefined): boolean {
    return user?.role === Role.Admin;
}

/**
 * Notification campaigns: a reason, a default message with {nombre} and a
 * fixed recipient list that staff sends one by one from WhatsApp Web (wa.me).
 * Nothing here sends a message; it only records who sent what and when.
 * The auth middleware verifies the token and RolesGuard requires the Admin or
 * Trainer role. A Trainer does not see payment status: campaigns with reason
 * overdue_payment or built with the `overdue` filter answer 404 by id, are left
 * out of the list and cannot be created (403); `flags.hasPaid` and
 * `filters.overdue` are omitted.
 */
@ApiTags("notification-campaigns")
@ApiForbiddenResponse({ description: "The token carries neither the Admin nor the Trainer role" })
@Roles(Role.Admin, Role.Trainer)
@UseGuards(RolesGuard)
@Controller("notification-campaigns")
export class NotificationCampaignsController {
    constructor(private readonly campaignsService: NotificationCampaignsService) {}

    @Post()
    @ApiOperation({
        summary: "Create a manual campaign",
        description:
            "Recipients are snapshotted now: the CLIENT-role clients matching `filters` (bulk-send semantics) " +
            "or exactly `clientIds`. Send one of them, not both. Returns { campaign, skipped }. " +
            SKIPPED_DESCRIPTION,
    })
    @ApiBody({ type: CreateCampaignDto })
    @ApiResponse({ status: 201, description: "{ campaign, skipped }" })
    @ApiResponse({ status: 400, description: "Invalid body, or both/neither filters and clientIds" })
    async create(@Body() dto: CreateCampaignDto, @CurrentUser() user: any) {
        return await this.campaignsService.create(dto, toNotificationActor(user), canSeePayments(user));
    }

    @Get()
    @ApiOperation({
        summary: "List campaigns, newest first",
        description: "Returns { items: Campaign[] }, each with counts { total, sent, pending, removed }.",
    })
    @ApiQuery({ name: "status", required: false, enum: CampaignStatus })
    @ApiQuery({ name: "reason", required: false, enum: CampaignReason })
    @ApiQuery({ name: "source", required: false, enum: CampaignSource })
    @ApiQuery({ name: "from", required: false, description: "ISO 8601 date, applied to createdAt" })
    @ApiQuery({
        name: "to",
        required: false,
        description: "ISO 8601 date, inclusive. A bare day (YYYY-MM-DD) covers that whole day (UTC).",
    })
    @ApiResponse({ status: 200, description: "{ items }" })
    @ApiResponse({ status: 400, description: "Invalid filter value" })
    async list(
        @CurrentUser() user: any,
        @Query("status") status?: string,
        @Query("reason") reason?: string,
        @Query("source") source?: string,
        @Query("from") from?: string,
        @Query("to") to?: string,
    ) {
        return await this.campaignsService.list({ status, reason, source, from, to }, canSeePayments(user));
    }

    @Get(":id")
    @ApiOperation({
        summary: "Campaign detail with its recipients",
        description:
            "Each recipient carries `message` (template with {nombre} replaced), `waLink` (wa.me URL with that message) " +
            "and `flags`: hasPaid (overdue_payment campaign and the client is no longer overdue), disabled " +
            "(client disabled or deleted), lastContact { sentAt, campaignTitle, sentByName } | null (most recent OTHER " +
            `sent recipient of the client across campaigns; the admin warns within RECENT_CONTACT_DAYS = ${RECENT_CONTACT_DAYS}).`,
    })
    @ApiResponse({ status: 200, description: "{ campaign, recipients }" })
    @ApiResponse({ status: 404, description: "Campaign not found" })
    async detail(@Param("id") id: string, @CurrentUser() user: any) {
        return await this.campaignsService.detail(id, canSeePayments(user));
    }

    @Post(":id/recipients")
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: "Add clients to a campaign",
        description:
            "Idempotent: clients already in the campaign are left unchanged. Returns the updated detail " +
            "{ campaign, recipients } plus " + SKIPPED_DESCRIPTION,
    })
    @ApiBody({ type: AddRecipientsDto })
    @ApiResponse({ status: 200, description: "{ campaign, recipients, skipped }" })
    @ApiResponse({ status: 404, description: "Campaign not found" })
    async addRecipients(@Param("id") id: string, @Body() dto: AddRecipientsDto, @CurrentUser() user: any) {
        return await this.campaignsService.addRecipients(
            id,
            dto.clientIds,
            toNotificationActor(user),
            canSeePayments(user),
        );
    }

    @Post(":id/recipients/:rid/remove")
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: "Remove a pending recipient",
        description: "Status removed and a `removed` attempt. An already removed recipient is returned unchanged.",
    })
    @ApiResponse({ status: 200, description: "The recipient" })
    @ApiResponse({ status: 404, description: "Recipient not found" })
    @ApiResponse({ status: 409, description: "The recipient is sent; undo the send first" })
    async removeRecipient(@Param("id") id: string, @Param("rid") rid: string, @CurrentUser() user: any) {
        return await this.campaignsService.removeRecipient(id, rid, toNotificationActor(user), canSeePayments(user));
    }

    @Post(":id/recipients/:rid/restore")
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: "Restore a removed recipient",
        description: "Back to pending with a `restored` attempt. A recipient that is not removed is returned unchanged.",
    })
    @ApiResponse({ status: 200, description: "The recipient" })
    @ApiResponse({ status: 404, description: "Recipient not found" })
    async restoreRecipient(@Param("id") id: string, @Param("rid") rid: string, @CurrentUser() user: any) {
        return await this.campaignsService.restoreRecipient(id, rid, toNotificationActor(user), canSeePayments(user));
    }

    @Post(":id/recipients/:rid/mark-sent")
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: "Mark a recipient as sent by the current staff user",
        description:
            "Status sent, sentAt=now, sentBy=current user and a `sent` attempt. " +
            "Idempotent: an already sent recipient is returned unchanged.",
    })
    @ApiResponse({ status: 200, description: "The recipient" })
    @ApiResponse({ status: 404, description: "Recipient not found" })
    @ApiResponse({ status: 409, description: "The recipient is removed; restore it first" })
    async markSent(@Param("id") id: string, @Param("rid") rid: string, @CurrentUser() user: any) {
        return await this.campaignsService.markSent(id, rid, toNotificationActor(user), canSeePayments(user));
    }

    @Post(":id/recipients/:rid/undo-sent")
    @HttpCode(HttpStatus.OK)
    @ApiOperation({
        summary: "Undo a mark-sent",
        description:
            `Allowed only within ${UNDO_SENT_WINDOW_MINUTES} minutes of sentAt: back to pending, clears sentAt/sentBy ` +
            "and records an `undone` attempt. A recipient that is not sent is returned unchanged.",
    })
    @ApiResponse({ status: 200, description: "The recipient" })
    @ApiResponse({ status: 404, description: "Recipient not found" })
    @ApiResponse({ status: 409, description: UNDO_WINDOW_EXPIRED_MESSAGE })
    async undoSent(@Param("id") id: string, @Param("rid") rid: string, @CurrentUser() user: any) {
        return await this.campaignsService.undoSent(id, rid, toNotificationActor(user), canSeePayments(user));
    }

    @Post(":id/close")
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: "Close a campaign" })
    @ApiResponse({ status: 200, description: "The campaign" })
    @ApiResponse({ status: 404, description: "Campaign not found" })
    async close(@Param("id") id: string, @CurrentUser() user: any) {
        return await this.campaignsService.close(id, canSeePayments(user));
    }

    @Post(":id/reopen")
    @HttpCode(HttpStatus.OK)
    @ApiOperation({ summary: "Reopen a closed campaign" })
    @ApiResponse({ status: 200, description: "The campaign" })
    @ApiResponse({ status: 404, description: "Campaign not found" })
    async reopen(@Param("id") id: string, @CurrentUser() user: any) {
        return await this.campaignsService.reopen(id, canSeePayments(user));
    }
}
