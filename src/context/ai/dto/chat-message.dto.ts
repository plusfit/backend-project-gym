import { ApiProperty } from '@nestjs/swagger';
import { IsString, Matches, MaxLength } from 'class-validator';

import { MAX_MESSAGE_LENGTH } from '../ai.constants';

export class ChatMessageDto {
  @ApiProperty({
    description: 'Mensaje para el asistente',
    maxLength: MAX_MESSAGE_LENGTH,
    example: '¿Qué horarios libres hay hoy?',
  })
  @IsString({ message: 'El mensaje debe ser un texto' })
  @Matches(/\S/, { message: 'El mensaje no puede estar vacío' })
  @MaxLength(MAX_MESSAGE_LENGTH, {
    message: `El mensaje no puede superar los ${MAX_MESSAGE_LENGTH} caracteres`,
  })
  message!: string;
}
