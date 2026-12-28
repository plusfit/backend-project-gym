import { Body, Controller, Get, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiOperation, ApiParam, ApiTags } from '@nestjs/swagger';

import { Role } from '@/src/context/shared/constants/roles.constant';
import { CurrentUser } from '@/src/context/shared/guards/roles/current-user.decorator';
import {
	assertSelfOrStaff,
	assertTrainerCanManageClient,
	type AuthenticatedUser,
} from '@/src/context/shared/guards/roles/ownership.utils';
import { Roles } from '@/src/context/shared/guards/roles/roles.decorator';
import { RolesGuard } from '@/src/context/shared/guards/roles/roles.guard';

import { ClientsService } from './clients.service';
import { AddAvailableDaysDto, UpdateAvailableDaysDto } from './dto/available-days.dto';
import { DailyDecrementService } from './services/daily-decrement.service';
import { YearlyPointsResetService } from './services/yearly-points-reset.service';

@ApiTags('Available Days Management')
@ApiBearerAuth()
@UseGuards(RolesGuard)
@Controller('clients/available-days')
export class AvailableDaysController {
	constructor(
		private readonly dailyDecrementService: DailyDecrementService,
		private readonly yearlyPointsResetService: YearlyPointsResetService,
		private readonly clientsService: ClientsService,
	) {}

	@Post(':clientId/add')
	@Roles(Role.Admin, Role.Trainer)
	@ApiOperation({ 
		summary: 'Add days to existing available days',
		description: 'Adds days to the current available days count for a client.'
	})
	@ApiParam({ name: 'clientId', description: 'Client ID to update' })
	@ApiBody({ type: AddAvailableDaysDto })
	async addAvailableDays(
		@Param('clientId') clientId: string,
		@Body() addDto: AddAvailableDaysDto,
		@CurrentUser() user: AuthenticatedUser,
	) {
		await assertTrainerCanManageClient(user, clientId, this.clientsService, {
			allowSelf: true,
		});
		return this.clientsService.addAvailableDays(clientId, addDto.daysToAdd);
	}

	@Get(':clientId')
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@ApiOperation({ 
		summary: 'Get available days for a specific client',
		description: 'Returns the current number of available days for a client.'
	})
	@ApiParam({ name: 'clientId', description: 'Client ID to query' })
	async getClientAvailableDays(
		@Param('clientId') clientId: string,
		@CurrentUser() user: AuthenticatedUser,
	) {
		assertSelfOrStaff(user, clientId);
		return this.clientsService.getClientAvailableDays(clientId);
	}

	@Patch(':clientId/update')
	@Roles(Role.Admin, Role.Trainer)
	@ApiOperation({ 
		summary: 'Update/correct available days for a client',
		description: 'Sets the exact number of available days for a client. Useful for correcting mistakes when the wrong amount was previously set.'
	})
	@ApiParam({ name: 'clientId', description: 'Client ID to update' })
	@ApiBody({ type: UpdateAvailableDaysDto })
	async updateAvailableDays(
		@Param('clientId') clientId: string,
		@Body() updateDto: UpdateAvailableDaysDto,
		@CurrentUser() user: AuthenticatedUser,
	) {
		await assertTrainerCanManageClient(user, clientId, this.clientsService, {
			allowSelf: true,
		});
		return this.clientsService.updateAvailableDays(clientId, updateDto.availableDays);
	}

	
	@Post('manual-decrement')
	@Roles(Role.Admin, Role.Trainer)
	@ApiOperation({ 
		summary: 'Manually trigger daily decrement',
		description: 'Manually decrements available days for all clients. Useful for testing or manual operations.'
	})
	async manualDecrement() {
		return this.dailyDecrementService.manualDecrement();
	}

	@Post('manual-points-reset')
	@Roles(Role.Admin, Role.Trainer)
	@ApiOperation({ 
		summary: 'Manually trigger yearly points reset',
		description: 'Manually resets available points to 0 for all clients. Useful for testing or manual operations.'
	})
	async manualPointsReset() {
		return this.yearlyPointsResetService.manualReset();
	}

	@Post(':clientId/manual-points-reset')
	@Roles(Role.Admin, Role.Trainer)
	@ApiOperation({ 
		summary: 'Manually reset points for specific client',
		description: 'Manually resets available points to 0 for a specific client.'
	})
	@ApiParam({ name: 'clientId', description: 'Client ID to reset points' })
	async manualPointsResetClient(
		@Param('clientId') clientId: string,
		@CurrentUser() user: AuthenticatedUser,
	) {
		await assertTrainerCanManageClient(user, clientId, this.clientsService, {
			allowSelf: true,
		});
		return this.yearlyPointsResetService.manualReset(clientId);
	}

	@Get('points/stats')
	@Roles(Role.Admin, Role.Trainer)
	@ApiOperation({ 
		summary: 'Get points statistics',
		description: 'Returns statistics about clients available points.'
	})
	async getPointsStats() {
		return this.yearlyPointsResetService.getPointsStats();
	}

	@Post(':clientId/manual-decrement')
	@Roles(Role.Admin, Role.Trainer)
	@ApiOperation({ 
		summary: 'Manually decrement days for specific client',
		description: 'Manually decrements available days for a specific client.'
	})
	@ApiParam({ name: 'clientId', description: 'Client ID to decrement' })
	async manualDecrementClient(
		@Param('clientId') clientId: string,
		@CurrentUser() user: AuthenticatedUser,
	) {
		await assertTrainerCanManageClient(user, clientId, this.clientsService, {
			allowSelf: true,
		});
		return this.dailyDecrementService.manualDecrement(clientId);
	}
}
