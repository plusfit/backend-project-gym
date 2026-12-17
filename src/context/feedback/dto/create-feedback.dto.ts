import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateIf,
  ValidationArguments,
  ValidationOptions,
} from 'class-validator';

import { FeedbackCategory } from '@/src/context/shared/enums/feedback-category.enum';

export const OTHER_COMMENT_MIN_LENGTH = 10;

/**
 * Exige un largo mínimo del comentario (sin espacios al borde) solo cuando la
 * categoría es "other"; en el resto de categorías el comentario es libre.
 */
function MinLengthWhenOther(min: number, validationOptions?: ValidationOptions) {
  return ValidateBy(
    {
      name: 'minLengthWhenOther',
      constraints: [min],
      validator: {
        validate: (value: unknown, args?: ValidationArguments) => {
          const dto = args?.object as CreateFeedbackDto | undefined;
          if (dto?.category !== FeedbackCategory.OTHER) {
            return true;
          }
          return typeof value === 'string' && value.trim().length >= min;
        },
        defaultMessage: () =>
          `El comentario debe tener al menos ${min} caracteres cuando la categoría es "otro"`,
      },
    },
    validationOptions,
  );
}

export class CreateFeedbackDto {
  @ApiProperty({
    description: 'Categoría del feedback',
    enum: Object.values(FeedbackCategory),
    example: FeedbackCategory.FACILITIES,
  })
  @IsNotEmpty()
  @IsString()
  @IsIn(Object.values(FeedbackCategory), {
    message: `La categoría debe ser una de: ${Object.values(FeedbackCategory).join(', ')}`,
  })
  category!: FeedbackCategory;

  @ApiPropertyOptional({
    description: 'Puntuación de 1 a 5. Obligatoria salvo en la categoría "other" (allí se ignora)',
    minimum: 1,
    maximum: 5,
    example: 4,
  })
  @ValidateIf(o => o.category !== FeedbackCategory.OTHER || o.rating !== undefined)
  @IsInt({ message: 'La puntuación debe ser un número entero' })
  @Min(1)
  @Max(5)
  rating?: number;

  @ApiPropertyOptional({
    description: `Comentario (máx. 1000). Obligatorio con al menos ${OTHER_COMMENT_MIN_LENGTH} caracteres en la categoría "other"`,
    maxLength: 1000,
    example: 'Las duchas del vestuario de hombres no tienen agua caliente',
  })
  @ValidateIf(o => o.category === FeedbackCategory.OTHER || o.comment !== undefined)
  @IsString()
  @MaxLength(1000)
  @MinLengthWhenOther(OTHER_COMMENT_MIN_LENGTH)
  comment?: string;

  @ApiPropertyOptional({
    description: 'Si es true, el admin no ve el nombre del cliente',
    default: false,
    example: false,
  })
  @IsOptional()
  @IsBoolean()
  anonymous?: boolean;
}
