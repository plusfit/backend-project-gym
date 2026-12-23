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
  Res,
  UseGuards,
} from "@nestjs/common";
import { ApiOperation, ApiResponse, ApiTags } from "@nestjs/swagger";

import { ClientsService } from "@/src/context/clients/clients.service";
import { GetClientsDto } from "@/src/context/clients/dto/get-clients.dto";
import { UpdateClientDto } from "@/src/context/clients/dto/update-client.dto";
import { Role } from "@/src/context/shared/constants/roles.constant";
import { CurrentUser } from "@/src/context/shared/guards/roles/current-user.decorator";
import {
  assertSelfOrAdmin,
  AuthenticatedUser,
} from "@/src/context/shared/guards/roles/ownership.utils";
import { Roles } from "@/src/context/shared/guards/roles/roles.decorator";
import { RolesGuard } from "@/src/context/shared/guards/roles/roles.guard";

import { ClientsIdsDto } from "./dto/clients-ids.dto";
import { CreateClientDto } from "./dto/create-client.dto";
import { ExportClientsDto } from "./dto/export-clients.dto";
import { UpdateAvatarDto } from "./dto/update-avatar.dto";
import { ValidatePasswordDto } from "./dto/validate-password.dto";
import { ClientFilters } from "./interfaces/clients.interface";

@ApiTags("clients")
@Controller("clients")
export class ClientsController {
  constructor(private readonly clientsService: ClientsService) { }

  @Get("export/csv")
  @ApiOperation({ summary: "Export clients to CSV" })
  @Roles(Role.Admin)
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
  @Roles(Role.Admin)
  @UseGuards(RolesGuard)
  getListClients(@Body() clientsIdsDto: ClientsIdsDto) {
    return this.clientsService.getListClients(clientsIdsDto.clientsIds);
  }

  @Get("count/active")
  @Roles(Role.Admin)
  @UseGuards(RolesGuard)
  @ApiOperation({ summary: "Get total count of active (non-disabled) clients" })
  @ApiResponse({ status: 200, description: "Returns the number of active clients" })
  async getActiveClientsCount() {
    return this.clientsService.getActiveClientsCount();
  }

  @Get()
  @Roles(Role.Admin)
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
  @Roles(Role.Admin, Role.User)
  @UseGuards(RolesGuard)
  findOne(@Param("id") id: string, @CurrentUser() user: AuthenticatedUser) {
    assertSelfOrAdmin(user, id);
    return this.clientsService.findOne(id);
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
  @Roles(Role.Admin, Role.User)
  @UseGuards(RolesGuard)
  async validatePassword(
    @Param("id") id: string,
    @Body() validatePasswordDto: ValidatePasswordDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    assertSelfOrAdmin(user, id);
    const isValid = await this.clientsService.validateClientPassword(id, validatePasswordDto.password);
    return { isValid };
  }

  @Patch(":id/avatar")
  @ApiOperation({ summary: "Update user avatar - Only authenticated user can update their own avatar" })
  @ApiResponse({ status: 200, description: "Avatar updated successfully" })
  @ApiResponse({ status: 403, description: "Forbidden - User can only update their own avatar" })
  @ApiResponse({ status: 404, description: "Client not found" })
  @Roles(Role.User, Role.Admin)
  @UseGuards(RolesGuard)
  async updateAvatar(
    @Param("id") id: string,
    @Body() updateAvatarDto: UpdateAvatarDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    assertSelfOrAdmin(user, id, "Solo puedes actualizar tu propia imagen de perfil");

    return this.clientsService.updateAvatar(id, updateAvatarDto.avatarUrl);
  }

  @Post("create")
  @Roles(Role.Admin)
  @UseGuards(RolesGuard)
  create(@Body() createClientDto: CreateClientDto) {
    return this.clientsService.create(createClientDto);
  }

  @Patch(":id")
  @Roles(Role.Admin, Role.User)
  @UseGuards(RolesGuard)
  update(
    @Param("id") id: string,
    @Body() updateClientDto: UpdateClientDto,
    @CurrentUser() user: AuthenticatedUser,
  ) {
    assertSelfOrAdmin(user, id, "Solo puedes actualizar tu propio perfil");

    if (user?.role !== Role.Admin) {
      const restrictedFields: Array<keyof UpdateClientDto> = [
        "role",
        "planId",
        "routineId",
        "availablePoints",
        "refreshToken",
      ];
      const hasRestrictedField = restrictedFields.some(
        (field) => updateClientDto[field] !== undefined,
      );
      if (hasRestrictedField) {
        throw new ForbiddenException(
          "No tienes permiso para modificar campos administrativos",
        );
      }
    }

    return this.clientsService.update(id, updateClientDto);
  }

  @Patch(":id/disabled")
  @Roles(Role.Admin)
  @UseGuards(RolesGuard)
  async toggleDisabled(
    @Param("id") id: string,
    @Body("disabled") disabled: boolean,
  ) {
    return this.clientsService.toggleDisabled(id, disabled);
  }

  @Delete(":id")
  @Roles(Role.Admin)
  @UseGuards(RolesGuard)
  remove(@Param("id") id: string) {
    return this.clientsService.remove(id);
  }
}
