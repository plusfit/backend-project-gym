import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";

import { Role } from "../shared/constants/roles.constant";
import type { dashboardPeriod } from "./dashboard-period";

@Injectable()
export class DashboardService {
  constructor(
    @InjectModel("Client") private clients: Model<unknown>,
    @InjectModel("Routine") private routines: Model<unknown>,
    @InjectModel("Payment") private payments: Model<unknown>,
    @InjectModel("GymAccess") private accesses: Model<unknown>,
  ) {}

  async summary(range: ReturnType<typeof dashboardPeriod>, includeIncome: boolean) {
    const {startDate, endDate, keys, daily, paymentStart, exclusiveEnd} = range;
    const midnight = (date: string) => {
      const guess = new Date(date + "T03:00:00Z");
      const hour = new Intl.DateTimeFormat("en-GB", {
        timeZone: "America/Montevideo", hour: "2-digit", hourCycle: "h23",
      }).format(guess);
      return new Date(guess.getTime() - Number(hour) * 3600000);
    };
    const [[clients], totals, [access]] = await Promise.all([
      this.clientSummary(),
      includeIncome ? this.payments.aggregate<{ _id: string; amount: number }>([
        { $match: { createdAt: { $gte: midnight(paymentStart), $lt: midnight(exclusiveEnd) } } },
        { $group: {
          _id: { $dateToString: { date: "$createdAt", format: daily ? "%Y-%m-%d" : "%Y-%m", timezone: "America/Montevideo" } },
          amount: { $sum: "$amount" },
        } },
      ]) : null,
      this.accesses.aggregate([
        { $match: { accessDay: { $gte: startDate, $lte: endDate } } },
        { $group: { _id: null, allowed: { $sum: { $cond: ["$successful", 1, 0] } },
            denied: { $sum: { $cond: ["$successful", 0, 1] } } } },
      ]),
    ]);
    const amounts = new Map(totals?.map(t => [t._id, t.amount] as const));
    return {
      active: clients?.counts[0]?.active ?? 0,
      overdue: clients?.counts[0]?.overdue ?? 0,
      assigned: clients?.counts[0]?.assigned ?? 0,
      routines: clients?.top ?? [],
      ...(totals ? { income: keys.map(period => ({ period, amount: amounts.get(period) ?? 0 })) } : {}),
      allowed: access?.allowed ?? 0,
      denied: access?.denied ?? 0,
    };
  }

  private clientSummary() {
    return this.clients.aggregate([
      { $match: { disabled: false, role: { $in: [Role.User, "Client"] } } },
      // Resolver cada rutina una sola vez y excluir referencias que ya no existen.
      { $group: {
        _id: { $convert: { input: "$routineId", to: "objectId", onError: null, onNull: null } },
        count: { $sum: 1 },
        overdue: { $sum: { $cond: [{ $and: [
          { $isNumber: "$availableDays" }, { $lte: ["$availableDays", 0] },
        ] }, 1, 0] } },
      } },
      { $lookup: { from: this.routines.collection.name, localField: "_id", foreignField: "_id", as: "routine" } },
      { $facet: {
        counts: [{ $group: { _id: null, active: { $sum: "$count" }, overdue: { $sum: "$overdue" },
          assigned: { $sum: { $cond: [{ $gt: [{ $size: "$routine" }, 0] }, "$count", 0] } },
        } }],
        top: [
          { $unwind: "$routine" },
          { $sort: { count: -1, "routine.name": 1 } },
          { $limit: 5 },
          { $project: { _id: 0, name: "$routine.name", count: 1 } },
        ],
      } },
    ]);
  }
}
