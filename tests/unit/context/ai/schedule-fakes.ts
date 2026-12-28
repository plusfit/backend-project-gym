import { vi } from "vitest";

import { SchedulesService } from "../../../../src/context/schedules/schedules.service";

export const CLIENT_ID = "507f1f77bcf86cd799439012";
export const OTHER_CLIENT_ID = "507f1f77bcf86cd799439013";

export const MONDAY_8 = "64b000000000000000000001";
export const MONDAY_19 = "64b000000000000000000002";
export const WEDNESDAY_8 = "64b000000000000000000003";
export const FRIDAY_8 = "64b000000000000000000004";

export interface FakeSchedule {
  _id: string;
  day: string;
  startTime: string;
  endTime: string;
  maxCount: number;
  clients: string[];
  disabled: boolean;
}

/** In-memory schedule repository with the same guarded enrolment as Mongo. */
export function createScheduleRepository() {
  const slot = (_id: string, day: string, hour: number): FakeSchedule => ({
    _id,
    day,
    startTime: String(hour),
    endTime: String(hour + 1),
    maxCount: 2,
    clients: [],
    disabled: false,
  });
  const schedules = [
    slot(MONDAY_8, "Lunes", 8),
    slot(MONDAY_19, "Lunes", 19),
    slot(WEDNESDAY_8, "Miércoles", 8),
    slot(FRIDAY_8, "Viernes", 8),
  ];
  const get = (id: string) => schedules.find(({ _id }) => _id === id)!;

  return {
    schedules,
    get,
    findById: vi.fn(async (id: string) => get(id) ?? null),
    getSchedules: vi.fn(async () => schedules),
    getSchedulesByUserId: vi.fn(async (clientId: string) =>
      schedules.filter(({ clients }) => clients.includes(clientId)),
    ),
    assignClientToSchedule: vi.fn(async (id: string, { clients }: { clients: string[] }) => {
      const schedule = get(id);
      if (schedule.clients.length + clients.length > schedule.maxCount) return null;
      schedule.clients.push(...clients);
      return schedule;
    }),
    deleteClientFromSchedule: vi.fn(async (id: string, clientId: string) => {
      const schedule = get(id);
      schedule.clients = schedule.clients.filter(client => client !== clientId);
      return schedule;
    }),
  };
}

/** Uses the real SchedulesService, so its own rules also apply. */
export function createScheduleContext() {
  const repository = createScheduleRepository();
  const client: Record<string, any> = {
    _id: CLIENT_ID,
    disabled: false,
    availableDays: 20,
    planId: "64c000000000000000000001",
  };
  const plan = { name: "Plan 3 días", days: 3 };
  const clientRepository = {
    getClientById: vi.fn(async (id: string) => (id === CLIENT_ID ? client : null)),
    getClientAvailableDays: vi.fn(async () => ({ availableDays: client.availableDays })),
    getRoutineById: vi.fn(),
  };
  const planRepository = { findOne: vi.fn(async () => plan) };
  const schedulesService = new SchedulesService(repository, {} as never, clientRepository);
  return { repository, client, plan, clientRepository, planRepository, schedulesService };
}
