import {
	BadRequestException,
	Body,
	Controller,
	Delete,
	ForbiddenException,
	forwardRef,
	Get,
	Inject,
	Param,
	Patch,
	Post,
	UseGuards,
} from "@nestjs/common";
import {
	ApiBody,
	ApiOperation,
	ApiParam,
	ApiResponse,
	ApiTags,
} from "@nestjs/swagger";

import { ClientsService } from "@/src/context/clients/clients.service";
import { Role } from "@/src/context/shared/constants/roles.constant";
import { CurrentUser } from "@/src/context/shared/guards/roles/current-user.decorator";
import {
	assertSelfOrStaff,
	assertTrainerCanManageClient,
	type AuthenticatedUser,
	getAuthenticatedUserId,
	isSameUserId,
	isStaffRole,
} from "@/src/context/shared/guards/roles/ownership.utils";
import { Roles } from "@/src/context/shared/guards/roles/roles.decorator";
import { RolesGuard } from "@/src/context/shared/guards/roles/roles.guard";

import { UpdateConfigDto } from "../config/dto/update-config.dto";
import { CreateScheduleDto } from "./dto/create-schedule.dto";
import { ToggleDisabledDto } from "./dto/toggle-disabled.dto";
import { UpdateScheduleDto } from "./dto/update-schedule.dto";
import { SchedulesService } from "./schedules.service";

@ApiTags("schedules")
@Controller("schedules")
export class SchedulesController {
	constructor(
		private readonly schedulesService: SchedulesService,
		@Inject(forwardRef(() => ClientsService))
		private readonly clientsService: ClientsService,
	) { }

	@Post()
	@Roles(Role.Admin, Role.Trainer)
	@UseGuards(RolesGuard)
	@ApiOperation({ summary: "Crear un nuevo horario" })
	@ApiResponse({ status: 201, description: "Horario creado exitosamente." })
	@ApiBody({ type: CreateScheduleDto })
	async create(
		@Body() createScheduleDto: CreateScheduleDto,
		@CurrentUser() user: AuthenticatedUser,
	) {
		if (user?.role === Role.Trainer && Array.isArray(createScheduleDto?.clients)) {
			for (const clientId of createScheduleDto.clients) {
				await assertTrainerCanManageClient(
					user,
					String(clientId),
					this.clientsService,
					{ allowSelf: true },
				);
			}
		}
		return this.schedulesService.createSchedule(createScheduleDto);
	}

	@Get()
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@UseGuards(RolesGuard)
	@ApiOperation({ summary: "Obtener todos los horarios" })
	@ApiResponse({ status: 200, description: "Lista de todos los horarios." })
	findAll() {
		return this.schedulesService.getAllSchedules();
	}

	@Get("enabled")
	@Roles(Role.Admin, Role.Trainer)
	@UseGuards(RolesGuard)
	@ApiOperation({ summary: "Obtener todos los horarios habilitados" })
	@ApiResponse({ status: 200, description: "Lista de horarios habilitados." })
	findEnabledSchedules() {
		return this.schedulesService.getEnabledSchedules();
	}

	@Get(":id")
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@UseGuards(RolesGuard)
	@ApiOperation({ summary: "Obtener un horario por ID" })
	@ApiResponse({ status: 200, description: "Horario encontrado." })
	@ApiResponse({ status: 404, description: "Horario no encontrado." })
	@ApiParam({ name: "id", type: String, description: "ID del horario" })
	findOne(@Param("id") id: string) {
		return this.schedulesService.getSchedule(id);
	}

	@Patch(":id")
	@Roles(Role.Admin, Role.Trainer)
	@UseGuards(RolesGuard)
	@ApiOperation({ summary: "Actualizar un horario por ID" })
	@ApiResponse({
		status: 200,
		description: "Horario actualizado exitosamente.",
	})
	@ApiResponse({ status: 404, description: "Horario no encontrado." })
	@ApiParam({ name: "id", type: String, description: "ID del horario" })
	@ApiBody({ type: UpdateScheduleDto })
	async update(
		@Param("id") id: string,
		@Body() updateScheduleDto: UpdateScheduleDto,
		@CurrentUser() user: AuthenticatedUser,
	) {
		if (
			updateScheduleDto?.clients !== undefined &&
			!Array.isArray(updateScheduleDto.clients)
		) {
			throw new BadRequestException("clients must be an array");
		}

		if (user?.role === Role.Trainer && Array.isArray(updateScheduleDto?.clients)) {
			const existing = await this.schedulesService.getSchedule(id);
			const existingClients: unknown[] = Array.isArray(existing?.clients)
				? existing.clients
				: [];
			const existingSet = new Set<string>(
				existingClients.map((clientId) => String(clientId).toLowerCase()),
			);
			const nextSet = new Set<string>(
				updateScheduleDto.clients.map((clientId) => String(clientId).toLowerCase()),
			);
			const changedClientIds = new Set<string>();
			for (const clientId of existingSet) {
				if (!nextSet.has(clientId)) changedClientIds.add(clientId);
			}
			for (const clientId of nextSet) {
				if (!existingSet.has(clientId)) changedClientIds.add(clientId);
			}
			for (const clientId of changedClientIds) {
				await assertTrainerCanManageClient(user, clientId, this.clientsService, {
					allowSelf: true,
				});
			}
		}
		return this.schedulesService.updateSchedule(id, updateScheduleDto);
	}

	@Delete(":id")
	@Roles(Role.Admin, Role.Trainer)
	@UseGuards(RolesGuard)
	@ApiOperation({ summary: "Eliminar un horario por ID" })
	@ApiResponse({ status: 200, description: "Horario eliminado exitosamente." })
	@ApiResponse({ status: 404, description: "Horario no encontrado." })
	@ApiParam({ name: "id", type: String, description: "ID del horario" })
	remove(@Param("id") id: string) {
		return this.schedulesService.deleteSchedule(id);
	}

	@Delete("deleteAll/:id")
	@Roles(Role.Admin, Role.Trainer)
	@UseGuards(RolesGuard)
	@ApiOperation({ summary: "Eliminar todos los horarios de un Cliente" })
	@ApiResponse({
		status: 200,
		description: "Horarios eliminados exitosamente.",
	})
	@ApiResponse({ status: 404, description: "Horarios no encontrados." })
	@ApiParam({ name: "id", type: String, description: "ID del Cliente" })
	async removeAllClientSchedules(
		@Param("id") id: string,
		@CurrentUser() user: AuthenticatedUser,
	) {
		await assertTrainerCanManageClient(user, id, this.clientsService, {
			allowSelf: true,
		});
		return this.schedulesService.deleteAllClientSchedules(id);
	}

	@Patch("assignClient/:scheduleId")
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@UseGuards(RolesGuard)
	@ApiOperation({ summary: "Asignar un Cliente a un Horario" })
	@ApiResponse({
		status: 200,
		description: "Cliente asignado exitosamente.",
	})
	@ApiResponse({ status: 404, description: "Cliente no encontrado." })
	@ApiParam({ name: "scheduleId", type: String, description: "ID del Horario" })
	async assignClientToSchedule(
		@Param("scheduleId") scheduleId: string,
		@Body() clientsIds: { clients: string[] },
		@CurrentUser() user: AuthenticatedUser,
	) {
		if (!isStaffRole(user?.role)) {
			const currentUserId = getAuthenticatedUserId(user);
			const requestedClients = clientsIds?.clients;
			if (
				!currentUserId ||
				!Array.isArray(requestedClients) ||
				requestedClients.length !== 1 ||
				!isSameUserId(requestedClients[0], currentUserId)
			) {
				throw new ForbiddenException(
					"Solo puedes inscribirte a ti mismo en un horario",
				);
			}
		} else if (
			user?.role === Role.Trainer &&
			Array.isArray(clientsIds?.clients)
		) {
			for (const clientId of clientsIds.clients) {
				await assertTrainerCanManageClient(
					user,
					String(clientId),
					this.clientsService,
					{ allowSelf: true },
				);
			}
		}

		return this.schedulesService.assignClientToSchedule(scheduleId, clientsIds);
	}

	@Delete("deleteClient/:scheduleId/:clientId")
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@UseGuards(RolesGuard)
	@ApiOperation({ summary: "Eliminar un Cliente de un Horario" })
	@ApiResponse({
		status: 200,
		description: "Cliente eliminado exitosamente.",
	})
	@ApiResponse({ status: 404, description: "Cliente no encontrado." })
	@ApiParam({ name: "scheduleId", type: String, description: "ID del Horario" })
	@ApiParam({ name: "clientId", type: String, description: "ID del Cliente" })
	async deleteClientFromSchedule(
		@Param("scheduleId") scheduleId: string,
		@Param("clientId") clientId: string,
		@CurrentUser() user: AuthenticatedUser,
	) {
		assertSelfOrStaff(user, clientId, "Solo puedes cancelar tus propios turnos");
		await assertTrainerCanManageClient(user, clientId, this.clientsService, {
			allowSelf: true,
		});
		const isClient = user?.role === Role.User;
		return this.schedulesService.deleteClientFromSchedule(scheduleId, clientId, isClient);
	}

	@Post("populateSchedules")
	@Roles(Role.Admin)
	@UseGuards(RolesGuard)
	populateSchedulesByConfig() {
		return this.schedulesService.populateSchedulesByConfig();
	}

	@Patch("updateScheduleConfig/:id")
	@Roles(Role.Admin)
	@UseGuards(RolesGuard)
	@ApiOperation({ summary: "Actualizar la configuración de un Horario" })
	@ApiResponse({
		status: 200,
		description: "Configuración de Horario actualizada exitosamente.",
	})
	updateScheduleConfig(
		@Param("id") id: string,
		@Body() updateConfigDto: UpdateConfigDto,
	) {
		return this.schedulesService.updateScheduleConfig(id, updateConfigDto);
	}

	@Get("user/:userId")
	@Roles(Role.Admin, Role.Trainer, Role.User)
	@UseGuards(RolesGuard)
	@ApiOperation({
		summary: "Obtener los días en los que un usuario está anotado",
	})
	@ApiResponse({ status: 200, description: "Lista de horarios del usuario." })
	@ApiResponse({
		status: 404,
		description: "No se encontraron horarios para el usuario.",
	})
	@ApiParam({ name: "userId", type: String, description: "ID del usuario" })
	getUserScheduleDays(
		@Param("userId") userId: string,
		@CurrentUser() user: AuthenticatedUser,
	) {
		assertSelfOrStaff(user, userId);
		return this.schedulesService.getUserScheduleDays(userId);
	}

	@Patch("toggle-day/:day")
	@Roles(Role.Admin, Role.Trainer)
	@UseGuards(RolesGuard)
	@ApiOperation({
		summary: "Habilitar/Deshabilitar un día completo (sin remover clientes)",
	})
	@ApiResponse({
		status: 200,
		description: "Día actualizado exitosamente.",
	})
	@ApiParam({ name: "day", type: String, description: "Día de la semana" })
	@ApiBody({ type: ToggleDisabledDto })
	toggleDayDisabled(
		@Param("day") day: string,
		@Body() toggleDto: ToggleDisabledDto,
	) {
		return this.schedulesService.toggleDayDisabled(day, toggleDto.disabled, toggleDto.disabledReason);
	}

	@Get("disabled-days")
	@Roles(Role.Admin, Role.Trainer)
	@UseGuards(RolesGuard)
	@ApiOperation({
		summary: "Obtener todos los días deshabilitados",
	})
	@ApiResponse({
		status: 200,
		description: "Lista de días deshabilitados.",
	})
	getDisabledDays() {
		return this.schedulesService.getDisabledDays();
	}

	@Patch("toggle-schedule/:id")
	@Roles(Role.Admin, Role.Trainer)
	@UseGuards(RolesGuard)
	@ApiOperation({
		summary: "Habilitar/Deshabilitar un horario específico (sin remover clientes)",
	})
	@ApiResponse({
		status: 200,
		description: "Horario actualizado exitosamente.",
	})
	@ApiParam({ name: "id", type: String, description: "ID del horario" })
	@ApiBody({ type: ToggleDisabledDto })
	toggleScheduleDisabled(
		@Param("id") id: string,
		@Body() toggleDto: ToggleDisabledDto,
	) {
		return this.schedulesService.toggleScheduleDisabled(id, toggleDto.disabled, toggleDto.disabledReason);
	}
}
