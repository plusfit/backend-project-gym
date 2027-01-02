import { firstValueFrom, of } from "rxjs";
import { expect, it, vi } from "vitest";

import { DashboardController } from "../../src/context/dashboard/dashboard.module";
import { PlansController } from "../../src/context/plans/plans.controller";
import { ProductsController } from "../../src/context/products/products.controller";
import { ResponseInterceptor } from "../../src/context/shared/interceptors/response-success.interceptor";

it.each([PlansController, ProductsController])("oculta precios anidados solo al entrenador en %s", async (controller) => {
  const source = { data: [{ name: "Ejemplo", price: 1500 }] };
  const read = (role: string) => firstValueFrom(new ResponseInterceptor().intercept({
    getClass: () => controller,
    switchToHttp: () => ({
      getResponse: () => ({statusCode: 200}),
      getRequest: () => ({user: {role}}),
    }),
  } as never, {handle: () => of(source)}));
  expect((await read("Trainer")).data.data[0]).toEqual({name: "Ejemplo"});
  expect((await read("Admin")).data.data[0].price).toBe(1500);
});

it("impide al entrenador modificar precios sin guardar cambios", async () => {
  const update = vi.fn();
  const controller = new PlansController({update} as never, {} as never);
  await expect(controller.update("p", {price: 1}, "Trainer")).rejects.toMatchObject({status: 403});
  expect(update).not.toHaveBeenCalled();
});

it("solo solicita ingresos para Admin", () => {
  const summary = vi.fn();
  const controller = new DashboardController({summary} as never);
  for (const role of ["Admin","Trainer"]) {
    controller.summary(role,"2026-01-01","2026-01-01");
    expect(summary).toHaveBeenLastCalledWith(expect.anything(), role === "Admin");
  }
});
