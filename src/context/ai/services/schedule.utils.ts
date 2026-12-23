import { Schedule } from '@/src/context/schedules/schemas/schedule.schema';
import { normalizeTimeFormat } from '@/src/context/shared/utils/date.utils';

/** "Miércoles" -> "Miercoles", matching EDay. */
export function normalizeDay(day: string): string {
  return day.normalize('NFD').replace(/[\u0300-\u036F]/g, '');
}

export function describeSchedule(schedule: Pick<Schedule, 'day' | 'startTime' | 'endTime'>): string {
  const start = normalizeTimeFormat(schedule.startTime);
  const end = normalizeTimeFormat(schedule.endTime);
  return `${schedule.day} de ${start} a ${end}`;
}

export function getAvailableSpots(schedule: Pick<Schedule, 'maxCount' | 'clients'>): number {
  return Math.max(schedule.maxCount - schedule.clients.length, 0);
}

/** Same rule as PlansService.findAssignableClientsBasedOnPlan. */
export function getWeeklyLimit(planDays: number): number {
  return planDays === 5 ? 6 : planDays;
}
