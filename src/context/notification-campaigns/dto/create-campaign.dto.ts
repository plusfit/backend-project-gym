import { ApiProperty, ApiPropertyOptional } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
    ArrayMaxSize,
    IsArray,
    IsBoolean,
    IsEnum,
    IsMongoId,
    IsNotEmpty,
    IsObject,
    IsOptional,
    IsString,
    Matches,
    MaxLength,
    ValidateNested,
} from "class-validator";

import { CampaignReason } from "../schemas/campaign.schema";

/** Same filters as the bulk-send screen. Recipients always have the CLIENT role. */
export class CampaignFiltersDto {
    @ApiPropertyOptional({ description: "Case-insensitive match on name, email or CI", example: "ana" })
    @IsOptional()
    @IsString()
    searchQ?: string;

    @ApiPropertyOptional({ description: "Only clients without a plan" })
    @IsOptional()
    @IsBoolean()
    withoutPlan?: boolean;

    @ApiPropertyOptional({ description: "Only disabled (true) or enabled (false) clients" })
    @IsOptional()
    @IsBoolean()
    disabled?: boolean;

    @ApiPropertyOptional({ description: "Only overdue clients: enabled with availableDays <= 0" })
    @IsOptional()
    @IsBoolean()
    overdue?: boolean;
}

export class CreateCampaignDto {
    @ApiProperty({ example: "Clase especial de sábado", maxLength: 200 })
    @IsString()
    @Matches(/\S/, { message: "title must not be blank" })
    @MaxLength(200)
    title!: string;

    @ApiProperty({ enum: CampaignReason, example: CampaignReason.SPECIAL_EVENT })
    @IsEnum(CampaignReason)
    reason!: CampaignReason;

    @ApiProperty({
        example: "¡Hola {nombre}! Este sábado tenemos clase especial.",
        description: "Default message; {nombre} is replaced by each recipient's name. Line breaks are preserved.",
        maxLength: 4096,
    })
    @IsString()
    @IsNotEmpty()
    @Matches(/\S/, { message: "messageTemplate must not be blank" })
    @MaxLength(4096)
    messageTemplate!: string;

    @ApiPropertyOptional({
        type: CampaignFiltersDto,
        description: "Recipients = CLIENT-role clients matching these filters. Send either filters or clientIds.",
    })
    @IsOptional()
    @IsObject()
    @ValidateNested()
    @Type(() => CampaignFiltersDto)
    filters?: CampaignFiltersDto;

    @ApiPropertyOptional({
        type: [String],
        example: ["507f1f77bcf86cd799439011"],
        description: "Recipients = exactly these clients. Send either filters or clientIds.",
    })
    @IsOptional()
    @IsArray()
    @ArrayMaxSize(1000)
    @IsMongoId({ each: true })
    clientIds?: string[];
}

export class AddRecipientsDto {
    @ApiProperty({ type: [String], example: ["507f1f77bcf86cd799439011"] })
    @IsArray()
    @ArrayMaxSize(1000)
    @IsMongoId({ each: true })
    clientIds!: string[];
}
