import { Inject, Injectable, Logger } from '@nestjs/common';

import { CLIENT_REPOSITORY } from '@/src/context/clients/repositories/clients.repository';
import { GymAccessRepository } from '@/src/context/gym-access/repositories/gym-access.repository';
import { PaymentsService } from '@/src/context/payments/payments.service';
import { PLAN_REPOSITORY } from '@/src/context/plans/repositories/plans.repository';
import { SchedulesService } from '@/src/context/schedules/schedules.service';
import { Schedule } from '@/src/context/schedules/schemas/schedule.schema';

import type { AiOperation, AiOperationType, AiRequestedOperation } from '../entities/ai.entity';
import { AiToolCall, AiToolDefinition } from '../providers/ai-provider';
import { AiRuleError } from './ai-rule.error';
import { getAvailableSpots, getWeeklyLimit, normalizeDay } from './schedule.utils';
import { ScheduleChangesService } from './schedule-changes.service';

const DAYS = ['Lunes', 'Martes', 'Miercoles', 'Jueves', 'Viernes', 'Sabado', 'Domingo'];
/** Start hour ranges: from (inclusive) to (exclusive). */
const TIME_RANGES: Record<string, [number, number]> = {
  morning: [0, 12],
  afternoon: [12, 18],
  evening: [18, 24],
};
const RECENT_ACCESSES = 20;
const RECENT_PAYMENTS = 3;
const MAX_RECOMMENDATIONS = 8;
const OPERATION_TYPES: AiOperationType[] = ['enroll', 'unenroll'];
const MAX_DESCRIPTION_LENGTH = 300;

export const PROPOSAL_TOOL = 'propose_schedule_changes';

function objectSchema(properties: Record<string, unknown>): Record<string, unknown> {
  // Strict mode requires every property to be listed; optional ones are nullable.
  return { type: 'object', properties, required: Object.keys(properties), additionalProperties: false };
}

/** No tool accepts a client id: it always comes from the JWT. */
export const AI_TOOLS: AiToolDefinition[] = [
  {
    name: 'get_schedules_and_availability',
    description:
      'Horarios semanales habilitados con sus cupos libres, y los turnos actuales del cliente. Usala siempre para obtener los scheduleId antes de proponer cambios.',
    parameters: objectSchema({
      day: { type: ['string', 'null'], enum: [...DAYS, null], description: 'Día. Por defecto, toda la semana' },
      onlyAvailable: { type: ['boolean', 'null'], description: 'true para ver solo horarios con cupo' },
    }),
  },
  {
    name: 'recommend_schedules',
    description:
      'Recomienda horarios con cupo en días que el cliente tiene libres, según sus turnos y asistencias habituales.',
    parameters: objectSchema({
      preferredTime: {
        type: ['string', 'null'],
        enum: [...Object.keys(TIME_RANGES), null],
        description: 'Franja preferida: mañana, tarde o noche',
      },
      days: { type: ['array', 'null'], items: { type: 'string', enum: DAYS }, description: 'Días preferidos' },
    }),
  },
  {
    name: 'get_my_routine',
    description: 'Rutina asignada al cliente, con sus subrutinas y ejercicios.',
    parameters: objectSchema({}),
  },
  {
    name: 'get_my_plan_status',
    description: 'Plan, días disponibles, asistencia, puntos y últimos pagos del cliente.',
    parameters: objectSchema({}),
  },
  {
    name: PROPOSAL_TOOL,
    description:
      'Prepara altas y bajas de turnos para que el cliente las confirme. NO realiza ningún cambio. Para cambiar un turno por otro incluí la baja y el alta en la misma llamada.',
    parameters: objectSchema({
      operations: {
        type: 'array',
        items: objectSchema({
          type: { type: 'string', enum: ['enroll', 'unenroll'] },
          scheduleId: { type: 'string', description: 'scheduleId devuelto por las otras herramientas' },
        }),
      },
    }),
  },
];

/**
 * Everything the model proposed in one chat turn. The client only ever sees all of
 * it together: half of a swap would make them lose a slot.
 */
export class ProposalDraft {
  /** Validated as a whole. Empty when there is nothing to show. */
  operations: AiOperation[] = [];
  /** Size of the largest rejected proposal: a later one cannot leave changes out. */
  private readonly required: Record<AiOperationType, number> = { enroll: 0, unenroll: 0 };
  /** Also counts the changes that could not be read, whose type is unknown. */
  private requiredTotal = 0;

  merge(requested: AiRequestedOperation[]): AiRequestedOperation[] {
    const all = [...this.operations, ...requested].map(({ type, scheduleId }) => ({ type, scheduleId }));
    return [...new Map(all.map(operation => [`${operation.type}:${operation.scheduleId}`, operation])).values()];
  }

  leavesChangesOut(operations: AiRequestedOperation[]): boolean {
    return (
      operations.length < this.requiredTotal ||
      OPERATION_TYPES.some(type => this.count(operations, type) < this.required[type])
    );
  }

  reject(operations: AiRequestedOperation[], unreadable: number): void {
    this.operations = [];
    this.requiredTotal = Math.max(this.requiredTotal, operations.length + unreadable);
    for (const type of OPERATION_TYPES) {
      this.required[type] = Math.max(this.required[type], this.count(operations, type));
    }
  }

  private count(operations: AiRequestedOperation[], type: AiOperationType): number {
    return operations.filter(operation => operation.type === type).length;
  }
}

@Injectable()
export class AiToolsService {
  private readonly logger = new Logger(AiToolsService.name);

  constructor(
    private readonly schedulesService: SchedulesService,
    private readonly scheduleChangesService: ScheduleChangesService,
    private readonly paymentsService: PaymentsService,
    private readonly gymAccessRepository: GymAccessRepository,
    @Inject(CLIENT_REPOSITORY)
    private readonly clientRepository: any,
    @Inject(PLAN_REPOSITORY)
    private readonly planRepository: any,
  ) {}

  /** Runs a read-only tool. Returns JSON for the model and never throws. */
  async run(clientId: string, call: AiToolCall): Promise<string> {
    try {
      return JSON.stringify(await this.query(clientId, call.name, this.parseArguments(call.arguments)));
    } catch (error) {
      return this.toFailure(error);
    }
  }

  /**
   * Validates every proposal call of one model response together with what the turn
   * already proposed, and leaves the result in the draft. One output for all calls.
   */
  async propose(clientId: string, calls: AiToolCall[], draft: ProposalDraft): Promise<string> {
    const parsed = calls.flatMap(call => this.parseOperations(call.arguments));
    const readable = parsed.filter((operation): operation is AiRequestedOperation => operation !== null);
    const unreadable = parsed.length - readable.length;
    const operations = draft.merge(readable);
    try {
      if (unreadable > 0) {
        throw new AiRuleError('Argumentos inválidos.');
      }
      if (draft.leavesChangesOut(operations)) {
        throw new AiRuleError(
          'La propuesta anterior fue rechazada e incluía más cambios. Mandá todos juntos en una sola llamada, o explicale al cliente por qué no se puede y preguntale cómo seguir.',
        );
      }
      draft.operations = await this.scheduleChangesService.validate(clientId, operations);
      return JSON.stringify({
        ok: true,
        status: 'awaiting_confirmation',
        next: 'Si falta algún cambio que pidió el cliente, volvé a llamar con todos juntos. Si no, terminá.',
      });
    } catch (error) {
      draft.reject(operations, unreadable);
      return this.toFailure(error);
    }
  }

  private toFailure(error: unknown): string {
    if (error instanceof AiRuleError) {
      return JSON.stringify({ ok: false, error: error.message });
    }
    this.logger.error(`Tool failed: ${error instanceof Error ? error.name : 'Unknown error'}`);
    return JSON.stringify({ ok: false, error: 'No se pudo obtener la información.' });
  }

  private query(clientId: string, name: string, args: Record<string, unknown>): Promise<unknown> {
    switch (name) {
      case 'get_schedules_and_availability':
        return this.getSchedules(clientId, args);
      case 'recommend_schedules':
        return this.recommendSchedules(clientId, args);
      case 'get_my_routine':
        return this.getRoutine(clientId);
      case 'get_my_plan_status':
        return this.getPlanStatus(clientId);
      default:
        throw new AiRuleError('Herramienta desconocida.');
    }
  }

  private async getSchedules(clientId: string, args: Record<string, unknown>) {
    const [enabled, mine] = await Promise.all([
      this.schedulesService.getEnabledSchedules() as Promise<Schedule[]>,
      this.schedulesService.getSchedulesByUserId(clientId),
    ]);
    const day = typeof args.day === 'string' ? normalizeDay(args.day) : undefined;
    const myIds = new Set(mine.map(({ _id }) => String(_id)));

    return {
      schedules: enabled
        .filter(schedule => !day || normalizeDay(schedule.day) === day)
        .filter(schedule => args.onlyAvailable !== true || getAvailableSpots(schedule) > 0)
        .map(schedule => ({
          ...this.toSlot(schedule),
          availableSpots: getAvailableSpots(schedule),
          enrolled: myIds.has(String(schedule._id)),
        })),
      mySchedules: mine.map(schedule => ({ ...this.toSlot(schedule), disabled: schedule.disabled === true })),
    };
  }

  private async recommendSchedules(clientId: string, args: Record<string, unknown>) {
    const [enabled, mine, history] = await Promise.all([
      this.schedulesService.getEnabledSchedules() as Promise<Schedule[]>,
      this.schedulesService.getSchedulesByUserId(clientId),
      this.gymAccessRepository.findByClientId(clientId, 1, RECENT_ACCESSES),
    ]);
    const range = typeof args.preferredTime === 'string' ? TIME_RANGES[args.preferredTime] : undefined;
    const days = Array.isArray(args.days) ? args.days.map(day => normalizeDay(String(day))) : [];
    const takenDays = new Set(mine.map(({ day }) => normalizeDay(day)));

    const usualHours = [
      ...mine.map(({ startTime }) => startTime),
      ...history.gymAccesses
        .filter(({ successful }) => successful)
        .map(({ scheduleStartTime }) => scheduleStartTime ?? ''),
    ]
      .map(time => Number.parseInt(time, 10))
      .filter(hour => !Number.isNaN(hour));
    const usualHour =
      usualHours.length > 0
        ? usualHours.reduce((total, hour) => total + hour, 0) / usualHours.length
        : undefined;
    const distance = (schedule: Schedule) =>
      usualHour === undefined ? 0 : Math.abs(Number.parseInt(schedule.startTime, 10) - usualHour);

    return {
      usualStartHour: usualHour === undefined ? null : Math.round(usualHour),
      recommendations: enabled
        .filter(schedule => getAvailableSpots(schedule) > 0)
        .filter(({ day }) => !takenDays.has(normalizeDay(day)))
        .filter(({ day }) => days.length === 0 || days.includes(normalizeDay(day)))
        .filter(({ startTime }) => {
          const hour = Number.parseInt(startTime, 10);
          return !range || (hour >= range[0] && hour < range[1]);
        })
        .sort((a, b) => distance(a) - distance(b))
        .slice(0, MAX_RECOMMENDATIONS)
        .map(schedule => ({ ...this.toSlot(schedule), availableSpots: getAvailableSpots(schedule) })),
    };
  }

  private async getRoutine(clientId: string) {
    const client = await this.getClient(clientId);
    const routine = client.routineId ? await this.clientRepository.getRoutineById(client.routineId) : null;
    if (!routine) {
      return { routine: null };
    }
    return {
      routine: {
        name: routine.name,
        description: this.shorten(routine.description),
        subRoutines: (routine.subRoutines ?? []).map((subRoutine: any) => ({
          name: subRoutine.name,
          category: subRoutine.category,
          exercises: (subRoutine.exercises ?? []).map((exercise: any) => ({
            name: exercise.name,
            description: this.shorten(exercise.description),
            category: exercise.category,
            series: exercise.series,
            reps: exercise.reps,
            minutes: exercise.minutes,
            rest: exercise.rest,
          })),
        })),
      },
    };
  }

  private async getPlanStatus(clientId: string) {
    const client = await this.getClient(clientId);
    const [plan, payments] = await Promise.all([
      client.planId ? this.planRepository.findOne(client.planId) : null,
      this.paymentsService.findAll({ clientId, page: 1, limit: RECENT_PAYMENTS }),
    ]);
    return {
      plan: plan
        ? { name: plan.name, daysPerWeek: plan.days, maxWeeklySchedules: getWeeklyLimit(plan.days) }
        : null,
      accountDisabled: client.disabled === true,
      availableDays: client.availableDays ?? 0,
      weeklyAttendance: client.weeklyAttendance ?? 0,
      consecutiveDays: client.consecutiveDays ?? 0,
      availablePoints: client.availablePoints ?? 0,
      lastPayments: payments.data.map(({ amount, createdAt }) => ({ amount, date: createdAt })),
    };
  }

  private async getClient(clientId: string): Promise<any> {
    const client = await this.clientRepository.getClientById(clientId);
    if (!client) {
      throw new AiRuleError('No encontramos tu usuario.');
    }
    return client;
  }

  /** Never includes the ids of the clients enrolled in the slot. */
  private toSlot(schedule: Schedule) {
    return {
      scheduleId: String(schedule._id),
      day: schedule.day,
      startTime: schedule.startTime,
      endTime: schedule.endTime,
    };
  }

  private shorten(text: string | undefined): string | undefined {
    return text && text.length > MAX_DESCRIPTION_LENGTH ? `${text.slice(0, MAX_DESCRIPTION_LENGTH)}…` : text;
  }

  private parseArguments(raw: string): Record<string, unknown> {
    try {
      const parsed: unknown = JSON.parse(raw || '{}');
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      // Handled below together with non-object JSON.
    }
    throw new AiRuleError('Argumentos inválidos.');
  }

  /** One entry per requested change; null when it cannot be read. */
  private parseOperations(raw: string): (AiRequestedOperation | null)[] {
    let operations: unknown;
    try {
      ({ operations } = this.parseArguments(raw));
    } catch {
      return [null];
    }
    if (!Array.isArray(operations)) {
      return [null];
    }
    return operations.map((operation: any) => {
      const type = operation?.type;
      const scheduleId = operation?.scheduleId;
      return (type === 'enroll' || type === 'unenroll') && typeof scheduleId === 'string'
        ? { type, scheduleId }
        : null;
    });
  }
}
