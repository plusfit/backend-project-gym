import { ApiProperty } from '@nestjs/swagger';
import { IsIn } from 'class-validator';

import type { AiFeedback } from '../entities/ai.entity';

export class MessageFeedbackDto {
  @ApiProperty({
    description: 'Valoración de la respuesta. null la elimina',
    enum: ['up', 'down'],
    nullable: true,
    type: String,
  })
  @IsIn(['up', 'down', null], { message: 'La valoración debe ser "up", "down" o null' })
  feedback!: AiFeedback | null;
}
