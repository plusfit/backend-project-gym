import { BadRequestException } from "@nestjs/common";

const day = 86400000;
const iso = (time: number) => new Date(time).toISOString().slice(0, 10);
const valid = (s: string) => typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s)
  && s >= "2000-01-01" && s < "9999-12-31" && Number.isFinite(Date.parse(s)) && iso(Date.parse(s)) === s;

export function dashboardPeriod(startDate: string, endDate: string, months: number) {
  if (!valid(startDate) || !valid(endDate) || endDate < startDate || ![3,6,12].includes(months)) {
    throw new BadRequestException("Período inválido");
  }
  const start = Date.parse(startDate);
  const end = Date.parse(endDate);
  const [year, month] = startDate.split("-").map(Number);
  const monthKey = (offset: number) => iso(Date.UTC(year, month - 1 + offset, 1)).slice(0, 7);
  const fullMonth = startDate.endsWith("-01") && end + day === Date.UTC(year, month, 1);
  const daily = !fullMonth && end - start < 31 * day;
  const keys: string[] = [];
  if (daily) {
    for (let t = start; t <= end; t += day) keys.push(iso(t));
  } else {
    for (let i = fullMonth ? 1 - months : 0; monthKey(i) <= endDate.slice(0,7); i++) keys.push(monthKey(i));
  }
  return {startDate, endDate, keys, daily, fullMonth,
    paymentStart: fullMonth ? keys[0] + "-01" : startDate, exclusiveEnd: iso(end + day)};
}
