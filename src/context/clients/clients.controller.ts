import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";

import { ClientsService } from "@/src/context/clients/clients.service";
import { GetClientsDto } from "@/src/context/clients/dto/get-clients.dto";
import { UpdateClientDto } from "@/src/context/clients/dto/update-client.dto";
import { normalizeRole, Role } from "@/src/context/shared/constants/roles.constant";
import { EClientRole } from "@/src/context/shared/enums/clients-role.enum";
import { CurrentUser } from "@/src/context/shared/guards/roles/current-user.decorator";
import {
  assertSelfOrStaff,
  assertTrainerCanManageClient,
  type AuthenticatedUser,
  canSeePayments,
  getAuthenticatedUserId,
  isSameUserId,
  isStaffRole,
} from "@/src/context/shared/guards/roles/ownership.utils";
import { Roles } from "@/src/context/shared/guards/roles/roles.decorator";
import { RolesGuard } from "@/src/context/shared/guards/roles/roles.guard";

import { NotificationsService } from "../notifications/notifications.service";
import { ClientsIdsDto } from "./dto/clients-ids.dto";
import { CreateClientDto } from "./dto/create-client.dto";
import { ExportClientsDto } from "./dto/export-clients.dto";
import { UpdateAvatarDto } from "./dto/update-avatar.dto";
import { ValidatePasswordDto } from "./dto/validate-password.dto";
import type { ClientFilters } from "./interfaces/clients.interface";

/**
 * All a member may send to PATCH /clients/:id, and all the client app sends.
 * Identity (email, CI), password and profile data are changed by staff.
 */
const SELF_EDITABLE_FIELDS = ["isOnboardingCompleted"];

@ApiTags("clients")
@Controller("clients")
export class ClientsController {
  constructor(
    private readonly clientsService: ClientsService,
    private readonly notificationsService: NotificationsService,
  ) { }

  @Get("export/csv")
  @ApiOperation({ summary: "Export clients to CSV" })
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  async exportCsv(@Query() exportClientsDto: ExportClientsDto, @Res() res: any) {
    const filters: ClientFilters = {
      name: exportClientsDto.name,
      email: exportClientsDto.email,
      CI: exportClientsDto.CI,
      role: exportClientsDto.role,
      withoutPlan: exportClientsDto.withoutPlan,
      disabled: exportClientsDto.disabled,
      overdue: exportClientsDto.overdue,
    };
    const csv = await this.clientsService.exportClientsCsv(filters, exportClientsDto.message);
    
    // Set content type and send raw string to bypass ResponseInterceptor
    res.type("text/csv").send(csv);
  }

  @Post("list")
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  getListClients(@Body() clientsIdsDto: ClientsIdsDto) {
    return this.clientsService.getListClients(clientsIdsDto.clientsIds);
  }

  @Get("count/active")
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: "Get total count of active (non-disabled) clients" })
  @ApiResponse({ status: 200, description: "Returns the number of active clients" })
  async getActiveClientsCount() {
    return this.clientsService.getActiveClientsCount();
  }

  @Get()
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  findAll(@Query() getClientsDto: GetClientsDto) {
    const filters: ClientFilters = {
      name: getClientsDto.name,
      email: getClientsDto.email,
      CI: getClientsDto.CI,
      role: getClientsDto.role,
      withoutPlan: getClientsDto.withoutPlan,
      disabled: getClientsDto.disabled,
      overdue: getClientsDto.overdue,
    };
    return this.clientsService.findAll(
      getClientsDto.page,
      getClientsDto.limit,
      filters,
    );
  }

  @Get("validate/ci/:ci")
  @ApiOperation({ summary: "Validate if a client exists by CI (Cédula)" })
  @ApiResponse({ status: 200, description: "Returns validation result with client data if exists" })
  async validateClientByCI(@Param("ci") ci: string) {
    return this.clientsService.validateClientByCI(ci);
  }

  @Get(":id")
  @Roles(Role.Admin, Role.Trainer, Role.User)
  @UseGuards(RolesGuard)
  findOne(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    assertSelfOrStaff(user, id);
    return this.clientsService.findOne(id);
  }

  @Get(":id/last-contact")
  @ApiResponse({ status: 403, description: "Admin or Trainer role required" })
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  @ApiOperation({
    summary: "Last time staff contacted this client",
    description:
      "Most recent campaign send or old notification of the client as { sentAt, reason, sentByName }, or null when " +
      "there was none. Undone sends do not count, and a Trainer does not get the sends of payment campaigns.",
  })
  @ApiResponse({ status: 200, description: "{ sentAt, reason, sentByName } | null" })
  @ApiResponse({ status: 400, description: "Invalid client id" })
  getLastContact(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    return this.notificationsService.getClientLastContact(id, canSeePayments(user));
  }

  @Get(":id/password")
  @ApiOperation({ summary: "Get client password information for admin" })
  @ApiResponse({ status: 200, description: "Returns the actual password for admin access" })
  @Roles(Role.Admin)
  @UseGuards(RolesGuard)
  async getClientPassword(@Param("id") id: string) {
    const plainPassword = await this.clientsService.getClientPlainPassword(id);
    return {
      hasPassword: !!plainPassword,
      password: plainPassword || null,
      message: plainPassword ? "Password retrieved successfully" : "No password set"
    };
  }

  @Post(":id/validate-password")
  @ApiOperation({ summary: "Validate client password" })
  @ApiResponse({ status: 200, description: "Returns validation result" })
  @Roles(Role.Admin, Role.Trainer, Role.User)
  @UseGuards(RolesGuard)
  async validatePassword(
    @Param("id") id: string,
    @Body() validatePasswordDto: ValidatePasswordDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    assertSelfOrStaff(user, id);
    await assertTrainerCanManageClient(user, id, this.clientsService, {
      allowSelf: true,
    });
    const isValid = await this.clientsService.validateClientPassword(id, validatePasswordDto.password);
    return { isValid };
  }

  @Patch(":id/avatar")
  @ApiOperation({ summary: "Update user avatar - Only authenticated user can update their own avatar" })
  @ApiResponse({ status: 200, description: "Avatar updated successfully" })
  @ApiResponse({ status: 403, description: "Forbidden - User can only update their own avatar" })
  @ApiResponse({ status: 404, description: "Client not found" })
  @Roles(Role.User, Role.Trainer, Role.Admin)
  @UseGuards(RolesGuard)
  async updateAvatar(
    @Param("id") id: string,
    @Body() updateAvatarDto: UpdateAvatarDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    assertSelfOrStaff(user, id, "Solo puedes actualizar tu propia imagen de perfil");
    await assertTrainerCanManageClient(user, id, this.clientsService, {
      allowSelf: true,
    });

    return this.clientsService.updateAvatar(id, updateAvatarDto.avatarUrl);
  }

  @Post("create")
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  create(
    @Body() createClientDto: CreateClientDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    if (
      user?.role !== Role.Admin &&
      createClientDto.role !== undefined &&
      createClientDto.role !== EClientRole.CLIENT
    ) {
      throw new ForbiddenException(
        "Solo un administrador puede crear cuentas con rol de administrador o entrenador",
      );
    }
    return this.clientsService.create(createClientDto);
  }

  @Patch(":id")
  @Roles(Role.Admin, Role.Trainer, Role.User)
  @UseGuards(RolesGuard)
  async update(
    @Param("id") id: string,
    @Body() updateClientDto: UpdateClientDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    assertSelfOrStaff(user, id, "Solo puedes actualizar tu propio perfil");

    if (
      updateClientDto.role !== undefined &&
      !Object.values(EClientRole).includes(updateClientDto.role)
    ) {
      throw new BadRequestException("Rol inválido");
    }

    if (!isStaffRole(user?.role)) {
      const hasRestrictedField = Object.entries(updateClientDto).some(
        ([field, value]) =>
          value !== undefined && !SELF_EDITABLE_FIELDS.includes(field),
      );
      if (hasRestrictedField) {
        throw new ForbiddenException(
          "No tienes permiso para modificar estos datos",
        );
      }
    } else if (user?.role !== Role.Admin) {
      const targetClient = await assertTrainerCanManageClient(
        user,
        id,
        this.clientsService,
        { allowSelf: true },
      );

      if (updateClientDto.role !== undefined) {
        const currentRole =
          normalizeRole(targetClient?.role) ?? EClientRole.CLIENT;
        if (updateClientDto.role !== currentRole) {
          throw new ForbiddenException(
            "Solo un administrador puede asignar o cambiar roles",
          );
        }
      }
    } else if (updateClientDto.role !== undefined) {
      if (isSameUserId(getAuthenticatedUserId(user), id)) {
        const targetClient = await this.clientsService.findOne(id);
        const currentRole = targetClient?.role ?? user?.role;
        if (updateClientDto.role !== currentRole) {
          throw new ForbiddenException("No puedes cambiar tu propio rol");
        }
      }
    }

    return this.clientsService.update(id, updateClientDto);
  }

  @Patch(":id/disabled")
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  async toggleDisabled(
    @Param("id") id: string,
    @Body("disabled") disabled: boolean,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await assertTrainerCanManageClient(user, id, this.clientsService, {
      allowSelf: false,
      message:
        "No tienes permiso para modificar el estado de esta cuenta",
    });
    return this.clientsService.toggleDisabled(id, disabled);
  }

  @Delete(":id")
  @Roles(Role.Admin, Role.Trainer)
  @UseGuards(RolesGuard)
  async remove(
    @Param("id") id: string,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    await assertTrainerCanManageClient(user, id, this.clientsService, {
      allowSelf: false,
      message: "No tienes permiso para eliminar esta cuenta",
    });
    return this.clientsService.remove(id);
  }
}
