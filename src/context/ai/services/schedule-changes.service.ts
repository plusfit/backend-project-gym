import { BadRequestException, Inject, Injectable, Logger } from '@nestjs/common';

import { CLIENT_REPOSITORY } from '@/src/context/clients/repositories/clients.repository';
import { PLAN_REPOSITORY } from '@/src/context/plans/repositories/plans.repository';
import { SchedulesService } from '@/src/context/schedules/schedules.service';
import { Schedule } from '@/src/context/schedules/schemas/schedule.schema';
import { EDay } from '@/src/context/shared/enums/days.enum';
import { validateMongoId } from '@/src/context/shared/utils/validateMongoId.validator';

import { MAX_OPERATIONS_PER_ACTION } from '../ai.constants';
import type { AiOperation, AiRequestedOperation } from '../entities/ai.entity';
import { describeSchedule, getAvailableSpots, getWeeklyLimit, normalizeDay } from './schedule.utils';

export interface ScheduleChangeResult {
  status: 'confirmed' | 'failed';
  resultSummary: string;
}

interface PlannedOperation extends AiOperation {
  day: string;
  label: string;
}

const GENERIC_FAILURE = 'Ocurrió un problema al aplicar el cambio.';

/** Validates and executes schedule changes for one client. */
@Injectable()
export class ScheduleChangesService {
  private readonly logger = new Logger(ScheduleChangesService.name);

  constructor(
    private readonly schedulesService: SchedulesService,
    @Inject(CLIENT_REPOSITORY)
    private readonly clientRepository: any,
    @Inject(PLAN_REPOSITORY)
    private readonly planRepository: any,
  ) {}

  /**
   * Checks every rule against the final state, without changing anything.
   * Throws BadRequestException with a readable reason.
   */
  async validate(clientId: string, requested: AiRequestedOperation[]): Promise<AiOperation[]> {
    const { operations } = await this.plan(clientId, requested);
    return operations.map(({ type, scheduleId, summary }) => ({ type, scheduleId, summary }));
  }

  /** Re-validates with fresh data, applies the changes and rolls back on failure. */
  async execute(clientId: string, requested: AiRequestedOperation[]): Promise<ScheduleChangeResult> {
    let operations: PlannedOperation[];
    let originalIds: Set<string>;
    try {
      ({ operations, enrolledIds: originalIds } = await this.plan(clientId, requested));
    } catch (error) {
      return {
        status: 'failed',
        resultSummary: `No hicimos ningún cambio. ${this.readableReason(error, clientId)}`,
      };
    }

    const ordered = this.inSafeOrder(operations);
    try {
      for (const operation of ordered) {
        await this.apply(operation.type, operation.scheduleId, clientId);
      }
    } catch (error) {
      this.logFailure('Schedule change failed, rolling back', error);
      const reason = this.readableReason(error, clientId);
      const outcome = await this.rollBack(clientId, ordered, originalIds);
      return { status: 'failed', resultSummary: `No pudimos completar el cambio. ${reason} ${outcome}` };
    }

    return {
      status: 'confirmed',
      resultSummary: `¡Listo! ${operations.map(({ summary }) => summary).join('. ')}.`,
    };
  }

  private async plan(
    clientId: string,
    requested: AiRequestedOperation[],
  ): Promise<{ operations: PlannedOperation[]; enrolledIds: Set<string> }> {
    if (requested.length === 0 || requested.length > MAX_OPERATIONS_PER_ACTION) {
      throw new BadRequestException('La cantidad de cambios pedidos no es válida.');
    }
    if (requested.some(({ scheduleId }) => !validateMongoId(scheduleId))) {
      throw new BadRequestException('Uno de los horarios no existe.');
    }
    if (new Set(requested.map(({ scheduleId }) => scheduleId)).size !== requested.length) {
      throw new BadRequestException('El mismo horario aparece más de una vez en el pedido.');
    }

    const [client, enrolled, schedules] = await Promise.all([
      this.clientRepository.getClientById(clientId),
      this.schedulesService.getSchedulesByUserId(clientId),
      this.schedulesService.getAllSchedules() as Promise<Schedule[]>,
    ]);
    if (!client) {
      throw new BadRequestException('No encontramos tu usuario.');
    }
    if (client.disabled) {
      throw new BadRequestException('Tu cuenta está deshabilitada. Consultá en recepción.');
    }

    const schedulesById = new Map(schedules.map(schedule => [String(schedule._id), schedule]));
    const enrolledIds = new Set(enrolled.map(schedule => String(schedule._id)));
    const finalState = new Map(enrolled.map(schedule => [String(schedule._id), schedule]));
    const targets: Schedule[] = [];

    const operations = requested.map(({ type, scheduleId }): PlannedOperation => {
      const schedule = schedulesById.get(scheduleId);
      if (!schedule) {
        throw new BadRequestException('Uno de los horarios no existe.');
      }
      const label = describeSchedule(schedule);
      if (type === 'unenroll') {
        this.assertCanUnenroll(schedule, label, enrolledIds.has(scheduleId));
        finalState.delete(scheduleId);
      } else {
        this.assertCanEnroll(schedule, label, enrolledIds.has(scheduleId));
        finalState.set(scheduleId, schedule);
        targets.push(schedule);
      }
      return {
        type,
        scheduleId,
        summary: `${type === 'enroll' ? 'Alta' : 'Baja'}: ${label}`,
        day: normalizeDay(schedule.day),
        label,
      };
    });

    if (targets.length > 0) {
      if ((client.availableDays ?? 0) <= 0) {
        throw new BadRequestException('No tenés días disponibles en tu membresía.');
      }
      this.assertOneSlotPerDay(targets, [...finalState.values()]);
      await this.assertWeeklyLimit(client.planId, finalState.size);
    }

    return { operations, enrolledIds };
  }

  private assertCanUnenroll(schedule: Schedule, label: string, isEnrolled: boolean): void {
    if (!isEnrolled) {
      throw new BadRequestException(`No estás anotado en ${label}.`);
    }
    const canCancel = this.schedulesService.canCancelAppointment(
      normalizeDay(schedule.day) as EDay,
      Number.parseInt(schedule.startTime, 10),
    );
    if (!canCancel) {
      throw new BadRequestException(
        `El límite para cancelar ${label} ya pasó. Podés intentarlo a partir del próximo domingo.`,
      );
    }
  }

  private assertCanEnroll(schedule: Schedule, label: string, isEnrolled: boolean): void {
    if (isEnrolled) {
      throw new BadRequestException(`Ya estás anotado en ${label}.`);
    }
    if (schedule.disabled) {
      throw new BadRequestException(`El horario ${label} está deshabilitado.`);
    }
    if (getAvailableSpots(schedule) === 0) {
      throw new BadRequestException(`No quedan cupos en ${label}.`);
    }
  }

  private assertOneSlotPerDay(targets: Schedule[], finalState: Schedule[]): void {
    for (const target of targets) {
      const sameDay = finalState.filter(({ day }) => normalizeDay(day) === normalizeDay(target.day));
      if (sameDay.length > 1) {
        throw new BadRequestException(`Solo podés tener un turno por día y ya tendrías otro el ${target.day}.`);
      }
    }
  }

  private async assertWeeklyLimit(planId: string | undefined, finalCount: number): Promise<void> {
    const plan = planId ? await this.planRepository.findOne(planId) : null;
    if (!plan) {
      throw new BadRequestException('No tenés un plan asignado. Consultá en recepción.');
    }
    const limit = getWeeklyLimit(plan.days);
    if (finalCount > limit) {
      throw new BadRequestException(
        `Tu plan permite hasta ${limit} turnos por semana y quedarías con ${finalCount}.`,
      );
    }
  }

  /**
   * Takes the new slots before giving up the old ones whenever possible. A slot on
   * the same day must wait: SchedulesService allows only one per day.
   */
  private inSafeOrder(operations: PlannedOperation[]): PlannedOperation[] {
    const removals = operations.filter(({ type }) => type === 'unenroll');
    const freedDays = new Set(removals.map(({ day }) => day));
    const enrolments = operations.filter(({ type }) => type === 'enroll');
    return [
      ...enrolments.filter(({ day }) => !freedDays.has(day)),
      ...removals,
      ...enrolments.filter(({ day }) => freedDays.has(day)),
    ];
  }

  private async apply(type: AiOperation['type'], scheduleId: string, clientId: string): Promise<void> {
    await (type === 'enroll'
      ? this.schedulesService.assignClientToSchedule(scheduleId, { clients: [clientId] })
      : this.schedulesService.deleteClientFromSchedule(scheduleId, clientId, true));
  }

  /**
   * Compares the real state with the original one instead of trusting which calls
   * succeeded: a write may have been applied even though it reported an error.
   */
  private async rollBack(
    clientId: string,
    applied: PlannedOperation[],
    originalIds: Set<string>,
  ): Promise<string> {
    try {
      const current = await this.getEnrolledIds(clientId);
      for (const { type, scheduleId } of [...applied].reverse()) {
        if (current.has(scheduleId) === originalIds.has(scheduleId)) {
          continue;
        }
        try {
          await (type === 'enroll'
            ? this.schedulesService.deleteClientFromSchedule(scheduleId, clientId, false)
            : this.schedulesService.assignClientToSchedule(scheduleId, { clients: [clientId] }));
        } catch (error) {
          this.logFailure(`Rollback of ${type} failed for schedule ${scheduleId}`, error);
        }
      }

      const restored = await this.getEnrolledIds(clientId);
      const differences = applied.filter(
        ({ scheduleId }) => restored.has(scheduleId) !== originalIds.has(scheduleId),
      );
      if (differences.length === 0) {
        return 'Tus horarios quedaron como estaban.';
      }
      this.logger.error(`Rollback incomplete for ${differences.length} schedule(s)`);
      const details = differences.map(({ type, label }) =>
        type === 'enroll' ? `quedaste anotado en ${label}` : `perdiste el turno de ${label}`,
      );
      return `Tampoco pudimos dejar todo como estaba: ${details.join(' y ')}. Revisá tus horarios o consultá en recepción.`;
    } catch (error) {
      this.logFailure('Rollback could not be verified', error);
      return 'No pudimos verificar cómo quedaron tus horarios. Revisalos o consultá en recepción.';
    }
  }

  private async getEnrolledIds(clientId: string): Promise<Set<string>> {
    const enrolled = await this.schedulesService.getSchedulesByUserId(clientId);
    return new Set(enrolled.map(schedule => String(schedule._id)));
  }

  /** SchedulesService puts raw client ids in some messages; those are not shown. */
  private readableReason(error: unknown, clientId: string): string {
    if (error instanceof BadRequestException && !error.message.includes(clientId)) {
      return error.message.endsWith('.') ? error.message : `${error.message}.`;
    }
    return GENERIC_FAILURE;
  }

  private logFailure(context: string, error: unknown): void {
    this.logger.error(`${context}: ${error instanceof Error ? error.name : 'Unknown error'}`);
  }
}
