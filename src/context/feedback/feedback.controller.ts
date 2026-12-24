import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { Role } from '@/src/context/shared/constants/roles.constant';
import { CurrentUser } from '@/src/context/shared/guards/roles/current-user.decorator';
import { Roles } from '@/src/context/shared/guards/roles/roles.decorator';
import { RolesGuard } from '@/src/context/shared/guards/roles/roles.guard';

import { CreateFeedbackDto } from './dto/create-feedback.dto';
import { GetFeedbacksDto } from './dto/get-feedbacks.dto';
import { UpdateFeedbackStatusDto } from './dto/update-feedback-status.dto';
import { FeedbackService } from './feedback.service';

@ApiTags('feedback')
@Controller('feedback')
export class FeedbackController {
  constructor(
    private readonly feedbackService: FeedbackService,
  ) {}

  // ========== RUTAS DE CLIENTE ==========

  @Post()
  @Roles(Role.Admin, Role.Trainer, Role.User)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Enviar feedback / sugerencia (cliente autenticado)' })
  @ApiResponse({ status: 201, description: 'Feedback enviado' })
  @ApiResponse({ status: 400, description: 'Datos inválidos o límite diario alcanzado' })
  async create(
    @CurrentUser('_id') clientId: string,
    @Body() createFeedbackDto: CreateFeedbackDto,
  ) {
    const feedback = await this.feedbackService.create(clientId, createFeedbackDto);

    return {
      success: true,
      message: 'Feedback enviado',
      data: feedback,
    };
  }

  // ========== RUTAS ADMINISTRATIVAS ==========

  @Get()
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Obtener feedbacks con filtros y paginación' })
  @ApiResponse({ status: 200, description: 'Lista paginada de feedbacks' })
  async findAll(@Query() queryDto: GetFeedbacksDto) {
    const result = await this.feedbackService.findAll(queryDto);
    return {
      success: true,
      data: result.data,
      pagination: result.pagination,
    };
  }

  @Patch(':id/status')
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Actualizar estado de un feedback' })
  @ApiResponse({ status: 200, description: 'Estado del feedback actualizado' })
  @ApiResponse({ status: 404, description: 'Feedback no encontrado' })
  async updateStatus(
    @Param('id') id: string,
    @Body() updateFeedbackStatusDto: UpdateFeedbackStatusDto,
  ) {
    const feedback = await this.feedbackService.updateStatus(id, updateFeedbackStatusDto.status);

    return {
      success: true,
      message: `Estado del feedback actualizado a ${updateFeedbackStatusDto.status}`,
      data: feedback,
    };
  }
}
