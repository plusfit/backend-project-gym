import { expect, it, vi } from "vitest";

import { DashboardService } from "../../src/context/dashboard/dashboard.service";
import { dashboardPeriod } from "../../src/context/dashboard/dashboard-period";

it("agrupa el período solicitado y completa los meses sin pagos", async () => {
  const clients = { aggregate: vi.fn().mockResolvedValue([{ counts: [], top: [] }]) };
  const payments = { aggregate: vi.fn().mockResolvedValue([{ _id: "2024-01", amount: 450 }]) };
  const accesses = { aggregate: vi.fn().mockResolvedValue([]) };
  const service = new DashboardService(clients as any, { collection: { name: "routines" } } as any,
    payments as any, accesses as any);
  const result = await service.summary(dashboardPeriod("2024-02-01","2024-02-29",3), true);
  expect(result.income).toEqual([
    { period: "2023-12", amount: 0 }, { period: "2024-01", amount: 450 }, { period: "2024-02", amount: 0 },
  ]);
  expect(result.active).toBe(0);
  expect(result.allowed).toBe(0);
  expect(accesses.aggregate.mock.calls[0][0][0].$match.accessDay).toEqual({
    $gte: "2024-02-01", $lte: "2024-02-29",
  });
  expect(payments.aggregate.mock.calls[0][0][0].$match.createdAt).toEqual({
    $gte: new Date("2023-12-01T03:00Z"), $lt: new Date("2024-03-01T03:00Z"),
  });
});

it("omite los ingresos y no consulta pagos sin permiso", async () => {
  const payments = {aggregate: vi.fn()};
  const empty = {aggregate: vi.fn().mockResolvedValue([])};
  const service = new DashboardService(empty as any, {collection:{name:"routines"}} as any, payments as any, empty as any);
  const summary = await service.summary(dashboardPeriod("2026-01-01","2026-01-01",6),false);
  expect(summary).not.toHaveProperty("income");
  expect(payments.aggregate).not.toHaveBeenCalled();
});

it("acepta días y semanas inclusive y rechaza fechas inválidas", () => {
  expect(dashboardPeriod("2025-12-30","2026-01-05",6).keys).toHaveLength(7);
  expect(dashboardPeriod("2026-01-01","2026-01-01",6).keys).toEqual(["2026-01-01"]);
  expect(() => dashboardPeriod("2026-02-29","2026-03-01",6)).toThrow();
  expect(() => dashboardPeriod("2026-03-02","2026-03-01",6)).toThrow();
});
