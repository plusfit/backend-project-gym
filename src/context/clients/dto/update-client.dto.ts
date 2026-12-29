import { OmitType, PartialType } from "@nestjs/swagger";
import {
	IsBoolean,
	IsEnum,
	IsNumber,
	IsOptional,
	ValidateIf,
} from "class-validator";

import { EClientRole } from "@/src/context/shared/enums/clients-role.enum";

import { CreateClientDto } from "./create-client.dto";

export class UpdateClientDto extends PartialType(
	OmitType(CreateClientDto, ["role"] as const),
) {
	@ValidateIf((object: UpdateClientDto) => object.role !== undefined)
	@IsEnum(EClientRole)
	role?: EClientRole;

	@IsOptional()
	@IsBoolean()
	isOnboardingCompleted?: boolean;

	@IsOptional()
	@IsNumber()
	availablePoints?: number;
}
