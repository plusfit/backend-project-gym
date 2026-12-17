import { ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsNumber, IsOptional, IsString, Max, Min } from 'class-validator';

import { FeedbackCategory } from '@/src/context/shared/enums/feedback-category.enum';
import { FeedbackStatus } from '@/src/context/shared/enums/feedback-status.enum';

export class GetFeedbacksDto {
  @ApiPropertyOptional({
    description: 'Start date to filter feedbacks (ISO format)',
    example: '2026-01-01T00:00:00.000Z'
  })
  @IsOptional()
  @IsString()
  dateFrom?: string;

  @ApiPropertyOptional({
    description: 'End date to filter feedbacks (ISO format, or YYYY-MM-DD to include the whole day)',
    example: '2026-12-31T23:59:59.999Z'
  })
  @IsOptional()
  @IsString()
  dateTo?: string;

  @ApiPropertyOptional({
    description: 'Search by client name (non anonymous only) or comment',
    example: 'ducha'
  })
  @IsOptional()
  @IsString()
  search?: string;

  @ApiPropertyOptional({
    description: 'Filter by category',
    enum: Object.values(FeedbackCategory),
    example: FeedbackCategory.CLEANING
  })
  @IsOptional()
  @IsString()
  @IsIn(Object.values(FeedbackCategory))
  category?: FeedbackCategory;

  @ApiPropertyOptional({
    description: 'Filter by rating (1-5)',
    minimum: 1,
    maximum: 5,
    example: 5
  })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(5)
  rating?: number;

  @ApiPropertyOptional({
    description: 'Filter by feedback status',
    enum: Object.values(FeedbackStatus),
    example: FeedbackStatus.NEW
  })
  @IsOptional()
  @IsString()
  @IsIn(Object.values(FeedbackStatus))
  status?: FeedbackStatus;

  @ApiPropertyOptional({
    description: 'Page number',
    minimum: 1,
    default: 1,
    example: 1
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  page?: number = 1;

  @ApiPropertyOptional({
    description: 'Items per page',
    minimum: 1,
    default: 10,
    example: 10
  })
  @IsOptional()
  @Type(() => Number)
  @IsNumber()
  @Min(1)
  limit?: number = 10;
}
