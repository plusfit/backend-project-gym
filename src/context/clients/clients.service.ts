import {
  forwardRef,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  NotFoundException,
} from "@nestjs/common";
import * as bcrypt from 'bcrypt';
import firebaseAdmin from "firebase-admin";

import { UpdateClientDto } from "@/src/context/clients/dto/update-client.dto";
import { CLIENT_REPOSITORY } from "@/src/context/clients/repositories/clients.repository";
import { Client } from "@/src/context/clients/schemas/client.schema";
import { PlansService } from "@/src/context/plans/plans.service";
import { Plan } from "@/src/context/plans/schemas/plan.schema";
import { Routine } from "@/src/context/routines/schemas/routine.schema";
import { EClientRole } from "@/src/context/shared/enums/clients-role.enum";
import { toTitleCase } from "@/src/context/shared/utils/string.utils";
import {
  normalizeWhatsAppMessage,
  toCsvField,
  toUruguayE164,
} from "@/src/context/shared/utils/whatsapp-message.utils";

import { NotificationsService } from "../notifications/notifications.service";
import { NotificationReason, NotificationStatus } from "../notifications/schemas/notification.schema";
import { SchedulesService } from "../schedules/schedules.service";
import { CreateClientDto } from "./dto/create-client.dto";
import type { ClientFilters } from "./interfaces/clients.interface";
import {
  stripSensitiveClientFields,
  stripSensitiveClientFieldsList,
} from "./utils/sanitize-client.util";

@Injectable()
export class ClientsService {
  constructor(
    @Inject(CLIENT_REPOSITORY)
    private readonly clientRepository: any,
    @Inject(forwardRef(() => PlansService))
    private readonly plansService: any,
    @Inject(forwardRef(() => SchedulesService))
    private readonly schedulesService: SchedulesService,
    private readonly notificationsService: NotificationsService,
  ) { }

  addFilter = (field: string, value: any, target: any) => {
    if (typeof value === "string" && value.trim() !== "") {
      target.$or.push({ [field]: { $regex: value, $options: "i" } });
    } else if (value) {
      target.$or.push({ [field]: value });
    }
  };

  private buildFilters(clientFilters: ClientFilters): any {
    const { name, email, CI, role, withoutPlan, disabled, overdue } = clientFilters;
    const filters: any = { $or: [] };

    if (role) {
      filters.role = role;
    }

    if (name || email || CI) {
      filters.$or = [];

      this.addFilter("userInfo.name", name, filters);
      this.addFilter("email", email, filters);
      this.addFilter("userInfo.CI", CI, filters);
    }

    if (withoutPlan) {
      filters.planId = { $in: [undefined, undefined, ""] }; // null, undefined o vacío
    }

    if (disabled !== undefined) {
      filters.disabled = disabled;
    }

    if (overdue) {
      filters.availableDays = { $lte: 0 };
      filters.disabled = false; // Solo clientes habilitados cuando se busca por atrasados
    }

    if (filters.$or && filters.$or.length === 0) {
      delete filters.$or;
    }

    return filters;
  }

  async findAll(page: number, limit: number, clientFilters: ClientFilters) {
    const offset = (page - 1) * limit;
    const filters = this.buildFilters(clientFilters);

    const [data, total] = await Promise.all([
      this.clientRepository.getClients(offset, limit, filters),
      this.clientRepository.countClients(filters),
    ]);

    return { data: stripSensitiveClientFieldsList(data), total, page, limit };
  }

  async exportClientsCsv(clientFilters: ClientFilters, message: string) {
    const filters = this.buildFilters(clientFilters);

    // Obtener todos los clientes sin límite
    const clients = await this.clientRepository.getClients(0, 0, filters);

    // Every recipient gets the same body, so normalize and quote it once.
    // The quoting is what lets the message keep its line breaks: a multiline
    // value is only legal in a CSV while it stays inside a quoted field.
    const messageField = toCsvField(normalizeWhatsAppMessage(message));

    const header = "to,message";
    const rows = clients
      .map((client: any) => {
        // Numbers that cannot be made E.164 are dropped instead of exported:
        // the notifications service rejects the whole upload on the first
        // invalid row, so one bad record would kill the entire campaign.
        const phone = toUruguayE164(client.userInfo?.phone);
        if (!phone) return null;
        return `${phone},${messageField}`;
      })
      .filter((row: any) => row !== null);

    return [header, ...rows].join("\n");
  }

  async getListClients(ids: string[]) {
    try {
      // Inicializamos un array vacío para almacenar los clientes obtenidos
      const clients = [];

      // Iteramos sobre los IDs de los clientes
      for (const id of ids) {
        // Esperamos a obtener el cliente de la base de datos
        const client = await this.clientRepository.getClientById(id);

        // Si el cliente existe, lo agregamos al array
        if (client) {
          clients.push(client);
        }
      }

      // Devolvemos el array de clientes obtenidos
      return stripSensitiveClientFieldsList(clients);
    } catch (error) {
      // eslint-disable-next-line no-console
      console.error("Error al obtener los clientes:", error);
      throw new Error("Error al obtener los clientes");
    }
  }

  async findOne(id: string) {
    const client = await this.clientRepository.getClientById(id);

    if (!client) {
      return null;
    }

    // Get client's schedules
    const schedules = await this.schedulesService.getSchedulesByUserId(id);

    // Format schedules as { "Lunes": "9-10", "Viernes": "15-16" }
    const schedulesFormatted: Record<string, string[]> = {};

    for (const schedule of schedules) {
      const timeRange = `${schedule.startTime}-${schedule.endTime}`;

      if (!schedulesFormatted[schedule.day]) {
        schedulesFormatted[schedule.day] = [];
      }

      schedulesFormatted[schedule.day].push(timeRange);
    }

    // Convert arrays to strings (join multiple time ranges with comma)
    const schedulesResult: Record<string, string> = {};
    for (const [day, timeRanges] of Object.entries(schedulesFormatted)) {
      schedulesResult[day] = timeRanges.join(", ");
    }

    return {
      ...stripSensitiveClientFields(client),
      schedules: schedulesResult
    };
  }

  async create(createClientDto: CreateClientDto) {
    try {
      // Set default role if not provided
      if (!createClientDto.role) {
        createClientDto.role = EClientRole.CLIENT;
      }

      // Parse name to Title Case if provided
      if (createClientDto.userInfo && createClientDto.userInfo.name) {
        createClientDto.userInfo.name = toTitleCase(
          createClientDto.userInfo.name,
        );
      }

      // Handle password if provided
      if (createClientDto.password) {
        // Store plain password for admin access
        createClientDto.plainPassword = createClientDto.password;

        // Hash the password for security
        const saltRounds = 10;
        createClientDto.password = await bcrypt.hash(
          createClientDto.password,
          saltRounds,
        );
      }
      const newClient = await this.clientRepository.createClient(createClientDto);

      return stripSensitiveClientFields(newClient);
    } catch (error: any) {
      throw new HttpException(
        `Error creating client: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async update(id: string, updateClientDto: UpdateClientDto) {
    updateClientDto.isOnboardingCompleted = true;
    if (updateClientDto.userInfo && updateClientDto.userInfo.name) {
      updateClientDto.userInfo.name = toTitleCase(
        updateClientDto.userInfo.name,
      );
    }
    const updatedClient = await this.clientRepository.updateClient(
      id,
      updateClientDto,
    );
    return stripSensitiveClientFields(updatedClient);
  }

  async updateAvatar(id: string, avatarUrl: string) {
    try {
      // Verify client exists
      const client = await this.clientRepository.getClientById(id);
      if (!client) {
        throw new NotFoundException(`Cliente con ID ${id} no encontrado`);
      }

      const updatedClient = await this.clientRepository.updateClient(id, {
        userInfo: { avatarUrl },
      });
      return stripSensitiveClientFields(updatedClient);
    } catch (error: any) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new HttpException(
        `Error al actualizar avatar: ${error.message}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async remove(id: string) {
    try {
      // First, check if the client exists
      const client = await this.findOne(id);
      if (!client) {
        throw new NotFoundException(`Client with ID ${id} not found`);
      }
      // Delete user from Firebase Auth using email
      if (client.email) {
        try {
          const auth = firebaseAdmin.auth();
          if (!auth)
            throw new Error("Firebase Auth no está inicializado");
          const firebaseUser = await auth.getUserByEmail(client.email);
          if (!firebaseUser)
            throw new NotFoundException(`Firebase user with email ${client.email} not found`);

          await auth.deleteUser(firebaseUser.uid);
        } catch (firebaseError: any) {
          // If user doesn't exist in Firebase (auth/user-not-found), continue with MongoDB deletion
          if (firebaseError.code !== 'auth/user-not-found') {
            console.error(
              `Error deleting user from Firebase Auth:`,
              firebaseError,
            );
            // Continue with MongoDB deletion even if Firebase fails
          }
        }
      }

      // Remove client from all schedules (similar to what's done in toggleDisabled)
      try {
        const schedules = await this.schedulesService.getAllSchedules();

        // Filter and update only the schedules that have the client
        const updates = schedules
          .filter((schedule: any) => schedule.clients.includes(id))
          .map((schedule: any) => {
            const updatedSchedule = {
              ...schedule.toObject(), // If it's a Mongoose document
              clients: schedule.clients.filter(
                (clientId: string) => clientId !== id,
              ),
            };

            return this.schedulesService.updateSchedule(
              schedule._id,
              updatedSchedule,
            );
          });

        // Wait for all schedule updates to complete
        await Promise.all(updates);
      } catch (scheduleError) {
        // Log the error but don't fail the delete operation
        console.error(
          `Error removing client ${id} from schedules:`,
          scheduleError,
        );
      }

      // Remove from MongoDB
      const result = await this.clientRepository.removeClient(id);

      //aca necesito borrar las notificaciones asociadas al cliente
      await this.notificationsService.removeByClientId(id);


      if (!result) {
        throw new HttpException(
          `Failed to delete client with ID ${id}`,
          HttpStatus.INTERNAL_SERVER_ERROR,
        );
      }

      return {
        message: `Client with ID ${id} deleted successfully from Firebase and MongoDB`,
        deleted: true,
      };
    } catch (error: any) {
      if (
        error instanceof NotFoundException ||
        error instanceof HttpException
      ) {
        throw error;
      }
      throw new HttpException(
        `Error deleting client: ${error.message}`,
        HttpStatus.INTERNAL_SERVER_ERROR,
      );
    }
  }

  async assignRoutineToClient(clientId: string, routineId: string) {
    const client: Client = await this.clientRepository.getClientById(clientId);
    if (!client) {
      throw new NotFoundException("Cliente no encontrado");
    }

    const routine: Routine =
      await this.clientRepository.getRoutineById(routineId);
    if (!routine) {
      throw new NotFoundException("Rutina no encontrada");
    }

    const plan: Plan = await this.plansService.findOne(client.planId);
    if (!plan) {
      throw new NotFoundException(`Plan con ID ${client.planId} no encontrado`);
    }

    if (plan.days < routine.subRoutines.length) {
      throw new HttpException(
        "The number of days in the plan must be greater than or equal to the number of subroutines in the routine",
        HttpStatus.BAD_REQUEST,
      );
    }

    const assignedClient = await this.clientRepository.assignRoutineToClient(
      clientId,
      routineId,
    );
    return stripSensitiveClientFields(assignedClient);
  }

  async assignPlanToClient(clientId: string, planId: Plan) {
    try {
      const updatedClient = await this.clientRepository.assignPlanToClient(
        clientId,
        planId,
      );
      return stripSensitiveClientFields(updatedClient);
    } catch (error: any) {
      throw new HttpException(
        `Error al asignar el plan al cliente: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async findClientsByPlanId(planId: string) {
    try {
      const clients = await this.clientRepository.findClientsByPlanId(planId);
      return stripSensitiveClientFieldsList(clients);
    } catch (error: any) {
      throw new HttpException(
        `Error al obtener los clientes por plan: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async updateUserInfo(clientId: string, userInfo: any) {
    try {
      const client = await this.findOne(clientId);
      if (!client) {
        throw new NotFoundException(`Client with ID ${clientId} not found`);
      }

      // Convert name to Title Case if present
      if (userInfo && userInfo.name) {
        userInfo.name = toTitleCase(userInfo.name);
      }

      // Merge existing userInfo with new userInfo
      const updatedUserInfo = { ...userInfo };

      // Update client with new userInfo
      console.log("updatedUserInfo", updatedUserInfo);
      return this.update(clientId, { userInfo: updatedUserInfo });
    } catch (error: any) {
      throw new HttpException(
        `Error updating client userInfo: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async toggleDisabled(clientId: string, disabled: boolean) {
    try {
      if (disabled) {
        const schedules = await this.schedulesService.getAllSchedules();

        // Filtrar y actualizar solo los horarios que tengan al cliente
        const updates = schedules
          .filter((schedule: any) => schedule.clients.includes(clientId))
          .map((schedule: any) => {
            const updatedSchedule = {
              ...schedule.toObject(), // Si es un documento de Mongoose
              clients: schedule.clients.filter((id: string) => id !== clientId),
            };

            return this.schedulesService.updateSchedule(
              schedule._id,
              updatedSchedule,
            );
          });

        await Promise.all(updates);
      }

      const client = await this.clientRepository.updateClient(clientId, {
        disabled,
        ...(disabled ? { availableDays: 0 } : {}),
        updatedAt: new Date(),
      });
      if (!client) {
        throw new NotFoundException(`Client with ID ${clientId} not found`);
      }

      return stripSensitiveClientFields(client);
    } catch (error: any) {
      throw new HttpException(
        `Error toggling disabled status for client: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async updatePoints(clientId: string, availablePoints: number) {
    try {
      const client = await this.findOne(clientId);
      if (!client) {
        throw new NotFoundException(`Client with ID ${clientId} not found`);
      }

      return await this.update(clientId, { availablePoints });
    } catch (error: any) {
      throw new HttpException(
        `Error updating client points: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async addPoints(clientId: string, points: number) {
    try {
      const client = await this.findOne(clientId);
      if (!client) {
        throw new NotFoundException(`Client with ID ${clientId} not found`);
      }

      const currentPoints = client.availablePoints || 0;
      const newPoints = currentPoints + points;

      return await this.update(clientId, { availablePoints: newPoints });
    } catch (error: any) {
      throw new HttpException(
        `Error adding points to client: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async updateAvailablePoints(clientId: string, points: number) {
    try {
      const client = await this.findOne(clientId);
      if (!client) {
        throw new NotFoundException(`Client with ID ${clientId} not found`);
      }

      return await this.update(clientId, { availablePoints: points });
    } catch (error: any) {
      throw new HttpException(
        `Error updating available points for client: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async getActiveClientsCount(): Promise<number> {
    try {
      const filters = { disabled: false };
      return await this.clientRepository.countClients(filters);
    } catch (error: any) {
      throw new HttpException(
        `Error getting active clients count: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async getClientPassword(clientId: string): Promise<string | null> {
    try {
      const client =
        await this.clientRepository.getClientWithPassword(clientId);
      return client?.password || null;
    } catch (error: any) {
      throw new HttpException(
        `Error getting client password: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async getClientPlainPassword(clientId: string): Promise<string | null> {
    try {
      const client =
        await this.clientRepository.getClientWithPassword(clientId);
      return client.plainPassword ?? client.userInfo?.password ?? null;
    } catch (error: any) {
      throw new HttpException(
        `Error getting client plain password: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async validateClientPassword(
    clientId: string,
    plainPassword: string,
  ): Promise<boolean> {
    try {
      const hashedPassword = await this.getClientPassword(clientId);
      if (!hashedPassword) {
        return false;
      }
      return await bcrypt.compare(plainPassword, hashedPassword);
    } catch (error: any) {
      throw new HttpException(
        `Error validating client password: ${error.message}`,
        error.status || 500,
      );
    }
  }

  /**
   * Find client by ID
   */
  async findById(clientId: string): Promise<Client> {
    try {
      const client = await this.clientRepository.findById(clientId);
      if (!client) {
        throw new NotFoundException(`Client with ID ${clientId} not found`);
      }
      return stripSensitiveClientFields(client);
    } catch (error: any) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new HttpException(
        `Error finding client: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async addAvailableDays(clientId: string, daysToAdd: number): Promise<Client> {
    try {
      if (daysToAdd <= 0) {
        throw new HttpException(
          "Days to add must be greater than 0",
          HttpStatus.BAD_REQUEST,
        );
      }

      const client = await this.clientRepository.getClientById(clientId);
      if (!client) {
        throw new NotFoundException(`Client with ID ${clientId} not found`);
      }
      
      const newDays = daysToAdd;

      const updatedClient = await this.clientRepository.updateClient(clientId, {
        availableDays: newDays,
        updatedAt: new Date(),
      });

      return stripSensitiveClientFields(updatedClient);
    } catch (error: any) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new HttpException(
        `Error adding available days: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async getClientAvailableDays(
    clientId: string,
  ): Promise<{ clientId: string; availableDays: number }> {
    try {
      const client = await this.clientRepository.getClientById(clientId);
      if (!client) {
        throw new NotFoundException(`Client with ID ${clientId} not found`);
      }

      return {
        clientId: client._id,
        availableDays: client.availableDays || 0,
      };
    } catch (error: any) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new HttpException(
        `Error getting available days: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async updateAvailableDays(
    clientId: string,
    newDays: number,
  ): Promise<Client> {
    try {
      if (newDays < 0) {
        throw new HttpException(
          "Available days cannot be negative",
          HttpStatus.BAD_REQUEST,
        );
      }

      const client = await this.clientRepository.getClientById(clientId);
      if (!client) {
        throw new NotFoundException(`Client with ID ${clientId} not found`);
      }

      const updatedClient = await this.clientRepository.updateClient(clientId, {
        availableDays: newDays,
        updatedAt: new Date(),
      });

      return stripSensitiveClientFields(updatedClient);
    } catch (error: any) {
      if (error instanceof NotFoundException) {
        throw error;
      }
      throw new HttpException(
        `Error updating available days: ${error.message}`,
        error.status || 500,
      );
    }
  }

  async validateClientByCI(ci: string): Promise<boolean> {
    try {
      const client = await this.clientRepository.findClientByCI(ci);
      return !!client;
    } catch (error: any) {
      throw new HttpException(
        `Error validating client by CI: ${error.message}`,
        error.status || 500,
      );
    }
  }
}
