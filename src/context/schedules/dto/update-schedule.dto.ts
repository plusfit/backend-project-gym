import { ApiPropertyOptional, OmitType, PartialType } from "@nestjs/swagger";
import { IsArray, IsMongoId, ValidateIf } from "class-validator";

import { CreateScheduleDto } from "./create-schedule.dto";

export class UpdateScheduleDto extends PartialType(
	OmitType(CreateScheduleDto, ["clients"] as const),
) {
	@ApiPropertyOptional({
		description: "Lista de IDs de clientes",
		example: ["60c72b2f5f1b2c6d88f0e0c6"],
		type: [String],
	})
	@ValidateIf((object: UpdateScheduleDto) => object.clients !== undefined)
	@IsArray()
	@IsMongoId({ each: true })
	clients?: string[];
}
