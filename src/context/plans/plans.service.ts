import { forwardRef, Inject, Injectable } from "@nestjs/common";

import { ClientsService } from "@/src/context/clients/clients.service";
import { PlanEntity } from "@/src/context/plans/entities/plan.entity";

import { SCHEDULE_REPOSITORY } from "../schedules/repositories/mongo-schedule.repository";
import { CreatePlanDto } from "./dto/create-plan.dto";
import { UpdatePlanDto } from "./dto/update-plan.dto";
import { PLAN_REPOSITORY } from "./repositories/plans.repository";
import { Plan } from "./schemas/plan.schema";

@Injectable()
export class PlansService {
	constructor(
		@Inject(forwardRef(() => ClientsService))
		private readonly clientsService: any,
		@Inject(PLAN_REPOSITORY)
		private readonly plansRepository: any,
		@Inject(SCHEDULE_REPOSITORY)
		private readonly scheduleRepository: any,
	) { }

	async create(createPlanDto: CreatePlanDto): Promise<PlanEntity> {
		return await this.plansRepository.createPlan(createPlanDto);
	}

	async getPlans(page: number, limit: number, name?: string, type?: string) {
		const offset = (page - 1) * limit;
		const filters: any = {};

		if (name) {
			filters.name = { $regex: name, $options: "i" };
		}

		if (type) {
			filters.type = type;
		}

		const [data, total] = await Promise.all([
			this.plansRepository.getPlans(offset, limit, filters),
			this.plansRepository.countPlans(filters),
		]);
		return { data, total, page, limit };
	}

	findByUserId(userId: string) {
		return this.plansRepository.findByUserId(userId);
	}

	findOne(id: string) {
		return this.plansRepository.findOne(id);
	}

	update(id: string, updatePlanDto: UpdatePlanDto) {
		return this.plansRepository.update(id, updatePlanDto);
	}

	async remove(id: string) {
		const clients = await this.getClientsByPlanId(id);
		if (clients.length > 0) {
			for (const client of clients) {
				await this.updateClientPlan(client._id, "");
			}
		}
		await this.plansRepository.remove(id);
	}

	assignPlanToClient(clientId: string, plan: Plan) {
		return this.clientsService.assignPlanToClient(clientId, plan);
	}

	async getClientsWithPlansAndSchedules(filters: any) {
		// Obtener todos los clientes que coincidan con los filtros
		const clients = await this.clientsService.findAll(
			undefined,
			undefined,
			filters,
		);

		if (!clients.data || clients.data.length === 0) {
			return [];
		}

		// Traer todos los planes en una sola consulta y mapearlos por ID
		const plans = await this.plansRepository.getPlans(0, 1000, {});
		const plansMap = new Map<string, any>(
			plans.map((plan: any) => [plan._id.toString(), plan])
		);

		// Traer todos los schedules en una sola consulta y armar un mapa por cliente
		const allSchedules = await this.scheduleRepository.getSchedules();
		const clientSchedulesMap = new Map<string, any[]>();
		for (const schedule of allSchedules) {
			const scheduleClients = schedule.clients || [];
			for (const clientId of scheduleClients) {
				const clientIdStr = clientId.toString();
				const list = clientSchedulesMap.get(clientIdStr) || [];
				list.push(schedule);
				clientSchedulesMap.set(clientIdStr, list);
			}
		}

		// Resolver los detalles en memoria
		const clientsWithDetails = clients.data.map((client: any) => {
			const clientIdStr = client._id.toString();
			const plan = client.planId
				? plansMap.get(client.planId.toString())
				: undefined;

			const assignedSchedules = clientSchedulesMap.get(clientIdStr) || [];

			return {
				...client,
				plan,
				assignedSchedules,
			};
		});

		return clientsWithDetails;
	}

	async findAssignableClientsBasedOnPlan(
		page: number,
		limit: number,
		name?: string,
		email?: string,
		CI?: string,
		hourId?: string,
	) {
		const filters: any = {};
		const offset = (page - 1) * limit;

		if (email) {
			filters.email = { $regex: email, $options: "i" };
		}

		if (name) {
			filters.name = { $regex: name, $options: "i" };
		}

		if (CI) {
			filters.CI = { $regex: CI, $options: "i" };
		}

		const hour = await this.scheduleRepository.findById(hourId);

		// Obtener todos los clientes con sus planes y schedules (sin paginar aún)
		const clients = await this.getClientsWithPlansAndSchedules(filters);

		// Filtrar clientes asignables
		const assignableClients = clients.filter((client: any) => {
			const clientDoc = client._doc ?? client;
			const planDays = client.plan?.days || 0;
			const assignedDays =
				client.assignedSchedules?.map((s: any) => s.day) || [];
			const hourDoc = hour?._doc ?? hour;
			const hourClients = hourDoc?.clients || [];

			// Permitir 6 horarios para planes de 5 días, y plan.days para el resto
			const maxAllowedSchedules = planDays === 5 ? 6 : planDays;

			return (
				assignedDays.length < maxAllowedSchedules &&
				clientDoc.role === "User" &&
				clientDoc.disabled === false &&
				!hourClients.includes(clientDoc._id)
			);
		});

		// **IMPORTANTE:** Obtener el total antes de la paginación
		const total = assignableClients.length;

		// **Verificar si el offset es válido** (para evitar errores si se pasa del total)
		if (offset >= total) {
			return { data: [], total, page: Math.floor(offset / limit) + 1, limit };
		}

		// Aplicar paginación manual correctamente
		const paginatedClients = assignableClients.slice(offset, offset + limit);

		return {
			data: paginatedClients.map((client: any) => {
				const clientDoc = client._doc ?? client;
				return {
					_id: clientDoc._id,
					name: clientDoc.userInfo?.name,
					CI: clientDoc.userInfo?.CI,
					email: clientDoc.email,
				};
			}),
			total, // Total de clientes asignables
			page: page, // Página actual
			limit, // Límite por página
		};
	}

	getClientsByPlanId(planId: string) {
		return this.clientsService.findClientsByPlanId(planId);
	}

	updateClientPlan(clientId: string, planId: string) {
		return this.clientsService.assignPlanToClient(clientId, planId);
	}
}
