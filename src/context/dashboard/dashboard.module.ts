import { BadRequestException, Controller, Get, Header, Module, Query, UseGuards } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";

import { ClientSchema } from "../clients/schemas/client.schema";
import { GymAccessSchema } from "../gym-access/schemas/gym-access.schema";
import { PaymentSchema } from "../payments/schemas/payment.schema";
import { RoutineSchema } from "../routines/schemas/routine.schema";
import { Role } from "../shared/constants/roles.constant";
import { CurrentUser } from "../shared/guards/roles/current-user.decorator";
import { Roles } from "../shared/guards/roles/roles.decorator";
import { RolesGuard } from "../shared/guards/roles/roles.guard";
import { DashboardService } from "./dashboard.service";
import { dashboardPeriod } from "./dashboard-period";

@Controller("dashboard")
export class DashboardController {
  constructor(private readonly service: DashboardService) {}

  @Get("summary")
  @Roles(Role.Admin, Role.Trainer)
  @Header("Cache-Control", "private, no-store")
  @UseGuards(RolesGuard)
  summary(@CurrentUser("role") role: string, @Query("startDate") startDate: string,
          @Query("endDate") endDate: string, @Query("months") months = "6",
          @Query("year") year?: string, @Query("month") month?: string) {
    if (typeof months !== "string" || !/^(3|6|12)$/.test(months)) throw new BadRequestException("Período inválido");
    // Compatibilidad con la selección mensual anterior.
    if (startDate === undefined && endDate === undefined && year && month
      && /^\d{4}$/.test(year) && /^(0?[1-9]|1[0-2])$/.test(month)) {
      startDate = year + "-" + month.padStart(2,"0") + "-01";
      endDate = new Date(Date.UTC(+year,+month,0)).toISOString().slice(0,10);
    }
    return this.service.summary(dashboardPeriod(startDate, endDate, Number(months)), role === Role.Admin);
  }
}

@Module({
  imports: [MongooseModule.forFeature([
    { name: "Client", schema: ClientSchema },
    { name: "Routine", schema: RoutineSchema },
    { name: "Payment", schema: PaymentSchema },
    { name: "GymAccess", schema: GymAccessSchema },
  ])],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
