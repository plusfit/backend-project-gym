import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Post,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { Role } from '@/src/context/shared/constants/roles.constant';
import { CurrentUser } from '@/src/context/shared/guards/roles/current-user.decorator';
import { Roles } from '@/src/context/shared/guards/roles/roles.decorator';
import { RolesGuard } from '@/src/context/shared/guards/roles/roles.guard';

import { AiService } from './ai.service';
import { ChatMessageDto } from './dto/chat-message.dto';
import { MessageFeedbackDto } from './dto/message-feedback.dto';

@ApiTags('ai')
@ApiBearerAuth('access-token')
@Controller('ai')
@Roles(Role.User, Role.Trainer, Role.Admin)
@UseGuards(RolesGuard)
export class AiController {
  constructor(private readonly aiService: AiService) {}

  @Get('history')
  @ApiOperation({ summary: 'Obtener la charla actual y el uso diario' })
  getHistory(@CurrentUser('_id') clientId: string) {
    return this.aiService.getHistory(clientId);
  }

  @Post('chat')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Enviar un mensaje al asistente' })
  @ApiResponse({ status: 429, description: 'Límite diario alcanzado' })
  @ApiResponse({ status: 503, description: 'Asistente no disponible' })
  chat(@CurrentUser('_id') clientId: string, @Body() { message }: ChatMessageDto) {
    return this.aiService.chat(clientId, message);
  }

  @Post('reset')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Iniciar una nueva charla' })
  reset(@CurrentUser('_id') clientId: string) {
    return this.aiService.reset(clientId);
  }

  @Post('actions/:actionId/confirm')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Confirmar y ejecutar una propuesta del asistente' })
  @ApiResponse({ status: 404, description: 'Acción no encontrada' })
  @ApiResponse({ status: 409, description: 'La acción ya no está pendiente o venció' })
  confirmAction(@CurrentUser('_id') clientId: string, @Param('actionId') actionId: string) {
    return this.aiService.confirmAction(clientId, actionId);
  }

  @Post('actions/:actionId/cancel')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Cancelar una propuesta del asistente' })
  @ApiResponse({ status: 404, description: 'Acción no encontrada' })
  @ApiResponse({ status: 409, description: 'La acción ya no está pendiente o venció' })
  cancelAction(@CurrentUser('_id') clientId: string, @Param('actionId') actionId: string) {
    return this.aiService.cancelAction(clientId, actionId);
  }

  @Post('messages/:messageId/feedback')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Valorar una respuesta del asistente' })
  @ApiResponse({ status: 404, description: 'Mensaje no encontrado' })
  setFeedback(
    @CurrentUser('_id') clientId: string,
    @Param('messageId') messageId: string,
    @Body() { feedback }: MessageFeedbackDto,
  ) {
    return this.aiService.setFeedback(clientId, messageId, feedback);
  }
}
