import { ApiProperty } from "@nestjs/swagger";
import { Type } from "class-transformer";
import {
	IsBoolean,
	IsNumber,
	IsOptional,
	ValidateNested,
} from "class-validator";

import { StepDataDto } from "./create-onboarding.dto";

export class UpdateOnboardingDto {
	@ApiProperty({
		description: "Current step in the onboarding process",
		example: 1,
		required: false,
	})
	@IsNumber()
	@IsOptional()
	step?: number;

	@ApiProperty({
		description: "Whether the onboarding process is completed",
		example: false,
		required: false,
	})
	@IsBoolean()
	@IsOptional()
	completed?: boolean;

	@ApiProperty({
		description: "Step-specific data for the onboarding process",
		type: StepDataDto,
		required: false,
	})
	@IsOptional()
	@ValidateNested()
	@Type(() => StepDataDto)
	data?: StepDataDto;
}
