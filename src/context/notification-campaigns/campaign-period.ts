import { CAMPAIGN_TIMEZONE } from "./notification-campaigns.constants";

const dayFormatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: CAMPAIGN_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
});

/** Calendar day of `date` in America/Montevideo, as YYYY-MM-DD. */
export function montevideoDay(date: Date): string {
    return dayFormatter.format(date);
}

/** ISO 8601 week of the Montevideo day of `date`, as YYYY-Www (e.g. 2026-W52). */
export function montevideoIsoWeek(date: Date): string {
    const [year, month, day] = montevideoDay(date).split("-").map(Number);
    const target = new Date(Date.UTC(year, month - 1, day));
    const weekday = target.getUTCDay() || 7;
    // The ISO year is the year of that week's Thursday.
    target.setUTCDate(target.getUTCDate() + 4 - weekday);
    const isoYear = target.getUTCFullYear();
    const week = Math.ceil(((target.getTime() - Date.UTC(isoYear, 0, 1)) / 86_400_000 + 1) / 7);
    return `${isoYear}-W${String(week).padStart(2, "0")}`;
}
