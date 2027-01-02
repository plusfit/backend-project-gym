import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';

import { ClientsService } from '@/src/context/clients/clients.service';
import { Role } from '@/src/context/shared/constants/roles.constant';
import { CurrentUser } from '@/src/context/shared/guards/roles/current-user.decorator';
import {
  assertSelfOrStaff,
  assertTrainerCanManageClient,
  type AuthenticatedUser,
  isStaffRole,
} from '@/src/context/shared/guards/roles/ownership.utils';
import { Roles } from '@/src/context/shared/guards/roles/roles.decorator';
import { RolesGuard } from '@/src/context/shared/guards/roles/roles.guard';

import { CreateExchangeDto } from './dto/create-exchange.dto';
import { CreateRewardDto } from './dto/create-reward.dto';
import { GetExchangesDto } from './dto/get-exchanges.dto';
import { GetRewardsDto } from './dto/get-rewards.dto';
import { UpdateExchangeStatusDto } from './dto/update-exchange-status.dto';
import { UpdateRewardDto } from './dto/update-reward.dto';
import { RewardsService } from './rewards.service';


@ApiTags('rewards')
@Controller('rewards')
export class RewardsController {
  constructor(
    private readonly rewardsService: RewardsService,
    private readonly clientsService: ClientsService,
  ) {}

  // ========== RUTAS ADMINISTRATIVAS ==========

  @Post()
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Crear un nuevo premio' })
  @ApiResponse({ status: 201, description: 'Premio creado exitosamente' })
  @ApiResponse({ status: 400, description: 'Datos inválidos o premio duplicado' })
  async create(@Body() createRewardDto: CreateRewardDto) {
    const reward = await this.rewardsService.createReward(createRewardDto);
    
    return {
      success: true,
      message: 'Reward created successfully',
      data: reward,
    };
  }

  @Get()
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Obtener todos los premios con filtros y paginación' })
  @ApiResponse({ status: 200, description: 'Lista paginada de premios' })
  async findAll(@Query() queryDto: GetRewardsDto) {
    const result = await this.rewardsService.findAllRewards(queryDto);
    return {
      success: true,
      data: result.data,
      pagination: result.pagination,
    };
  }

  @Get('catalog')
  @Roles(Role.Admin, Role.Trainer, Role.User)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Obtener catálogo público de premios habilitados' })
  @ApiResponse({ status: 200, description: 'Lista de premios disponibles para canje' })
  async getCatalog() {
    const rewards = await this.rewardsService.findNotDisabledRewards();
    return {
      success: true,
      data: rewards,
    };
  }

  @Get(':id')
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Obtener un premio específico por ID' })
  @ApiResponse({ status: 200, description: 'Premio encontrado' })
  @ApiResponse({ status: 404, description: 'Premio no encontrado' })
  async findOne(@Param('id') id: string) {
    const reward = await this.rewardsService.findRewardById(id);
    return {
      success: true,
      data: reward,
    };
  }

  @Patch(':id')
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Actualizar un premio' })
  @ApiResponse({ status: 200, description: 'Premio actualizado exitosamente' })
  @ApiResponse({ status: 404, description: 'Premio no encontrado' })
  async update(@Param('id') id: string, @Body() updateRewardDto: UpdateRewardDto) {
    const reward = await this.rewardsService.updateReward(id, updateRewardDto);
    
    return {
      success: true,
      message: 'Reward updated successfully',
      data: reward,
    };
  }

  @Patch(':id/toggle-disabled')
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Habilitar/deshabilitar un premio' })
  @ApiResponse({ status: 200, description: 'Estado del premio actualizado' })
  @ApiResponse({ status: 404, description: 'Premio no encontrado' })
  async toggleDisabled(@Param('id') id: string) {
    const reward = await this.rewardsService.toggleRewardDisabled(id);
    return {
      success: true,
      message: `Reward ${reward.disabled ? 'disabled' : 'enabled'} successfully`,
      data: reward,
    };
  }

  @Delete(':id')
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Eliminar un premio' })
  @ApiResponse({ status: 200, description: 'Premio eliminado exitosamente' })
  @ApiResponse({ status: 404, description: 'Premio no encontrado' })
  @ApiResponse({ status: 400, description: 'No se puede eliminar premio con canjes asociados' })
  async remove(@Param('id') id: string) {
    await this.rewardsService.deleteReward(id);
    return {
      success: true,
      message: 'Reward deleted successfully',
    };
  }

  // ========== RUTAS DE CANJES ==========

  @Post('exchange')
  @Roles(Role.Admin, Role.Trainer, Role.User)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Realizar canje de premio' })
  @ApiResponse({ status: 201, description: 'Canje realizado exitosamente' })
  @ApiResponse({ status: 400, description: 'Error en el canje (puntos insuficientes, premio no disponible, etc.)' })
  async realizarExchange(
    @Body() createExchangeDto: CreateExchangeDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    assertSelfOrStaff(
      user,
      createExchangeDto.clientId,
      'Solo puedes realizar canjes para tu propia cuenta',
    );
    await assertTrainerCanManageClient(
      user,
      createExchangeDto.clientId,
      this.clientsService,
      { allowSelf: true },
    );
    if (!isStaffRole(user?.role) && createExchangeDto.adminId) {
      throw new ForbiddenException('No tienes permiso para especificar adminId');
    }
    const result = await this.rewardsService.performExchange(createExchangeDto);
    
    return {
      success: result.success,
      message: result.message,
      data: result.success ? {
        exchange: result.exchange,
        remainingPoints: result.remainingPoints,
      } : null,
    };
  }

  @Get('exchanges/history')
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Obtener historial de canjes con filtros y paginación' })
  @ApiResponse({ status: 200, description: 'Lista paginada de canjes' })
  async getHistorialExchanges(@Query() queryDto: GetExchangesDto) {
    const result = await this.rewardsService.findAllExchanges(queryDto);
    return {
      success: true,
      data: result.data,
      pagination: result.pagination,
    };
  }

  @Get('exchanges/:id')
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Obtener un canje específico por ID' })
  @ApiResponse({ status: 200, description: 'Canje encontrado' })
  @ApiResponse({ status: 404, description: 'Canje no encontrado' })
  async findExchange(@Param('id') id: string) {
    const exchange = await this.rewardsService.findExchangeById(id);
    return {
      success: true,
      data: exchange,
    };
  }

  @Patch('exchanges/:exchangeId/status')
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Actualizar estado de un canje' })
  @ApiResponse({ status: 200, description: 'Estado del canje actualizado exitosamente' })
  @ApiResponse({ status: 404, description: 'Canje no encontrado' })
  @ApiResponse({ status: 400, description: 'Error al actualizar el estado del canje' })
  async updateExchangeStatus(
    @Param('exchangeId') exchangeId: string,
    @Body() updateExchangeStatusDto: UpdateExchangeStatusDto,
  ) {
    const exchange = await this.rewardsService.updateExchangeStatus(exchangeId, updateExchangeStatusDto);
    
    return {
      success: true,
      message: `Estado del canje actualizado a ${updateExchangeStatusDto.status}`,
      data: exchange,
    };
  }

  @Get('exchanges/client/:clienteId')
  @Roles(Role.Admin, Role.Trainer, Role.User)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: 'Obtener canjes de un cliente específico' })
  @ApiResponse({ status: 200, description: 'Lista de canjes del cliente' })
  async getExchangesClient(
    @Param('clienteId') clienteId: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    assertSelfOrStaff(user, clienteId);
    const exchanges = await this.rewardsService.findExchangesByClientId(clienteId);
    return {
      success: true,
      data: exchanges,
    };
  }
}