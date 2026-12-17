import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsString } from 'class-validator';

import { FeedbackStatus } from '@/src/context/shared/enums/feedback-status.enum';

export class UpdateFeedbackStatusDto {
  @ApiProperty({
    description: 'Nuevo estado del feedback',
    enum: Object.values(FeedbackStatus),
    example: FeedbackStatus.IN_REVIEW,
  })
  @IsNotEmpty()
  @IsString()
  @IsIn(Object.values(FeedbackStatus), {
    message: `El estado debe ser uno de: ${Object.values(FeedbackStatus).join(', ')}`,
  })
  status!: FeedbackStatus;
}
