import { DateTime } from "luxon";
import type { AppConfig, ProgramRule, Weekday } from "./types.js";

export function nowInTz(timezone: string): DateTime {
  return DateTime.now().setZone(timezone);
}

export function targetBookingDate(config: AppConfig, now = nowInTz(config.timezone)): DateTime {
  return now.startOf("day").plus({ days: config.bookingWindowDays });
}

export function weekdayName(dt: DateTime): Weekday {
  return dt.toFormat("cccc") as Weekday;
}

export function programsForDate(config: AppConfig, date: DateTime): ProgramRule[] {
  const day = weekdayName(date);
  return config.programs.filter((p) => p.weekdays.includes(day));
}

/** Minutes from midnight for HH:mm */
export function minutesFromMidnight(hhmm: string): number {
  const [h, m] = hhmm.split(":").map(Number);
  return h * 60 + m;
}

/**
 * Next window-open instant at or after `now` (club-local midnight/open time
 * for advancing the booking horizon).
 */
export function nextWindowOpen(config: AppConfig, now = nowInTz(config.timezone)): DateTime {
  const [h, m] = config.windowOpenTime.split(":").map(Number);
  let open = now.set({ hour: h, minute: m, second: 0, millisecond: 0 });
  if (open <= now) {
    open = open.plus({ days: 1 });
  }
  return open;
}

export function msUntil(dt: DateTime, now = DateTime.now()): number {
  return Math.max(0, dt.toMillis() - now.toMillis());
}

export function isInBurstWindow(
  config: AppConfig,
  now = nowInTz(config.timezone),
): boolean {
  const [h, m] = config.windowOpenTime.split(":").map(Number);
  const openToday = now.set({ hour: h, minute: m, second: 0, millisecond: 0 });
  const burstEnd = openToday.plus({ minutes: config.burstDurationMinutes });
  return now >= openToday && now <= burstEnd;
}

/** Parse times like "7:00 PM", "19:00", "5-7pm" fragments into minutes. */
export function parseDisplayTimeToMinutes(text: string): number | null {
  const cleaned = text.trim().replace(/\./g, "");
  const m24 = cleaned.match(/^(\d{1,2}):(\d{2})$/);
  if (m24) {
    return Number(m24[1]) * 60 + Number(m24[2]);
  }
  const m12 = cleaned.match(/^(\d{1,2}):(\d{2})\s*(AM|PM)$/i);
  if (m12) {
    let hour = Number(m12[1]);
    const min = Number(m12[2]);
    const ap = m12[3].toUpperCase();
    if (ap === "PM" && hour < 12) hour += 12;
    if (ap === "AM" && hour === 12) hour = 0;
    return hour * 60 + min;
  }
  return null;
}

export function timesOverlap(
  eventStartMin: number,
  eventEndMin: number,
  ruleStartMin: number,
  ruleEndMin: number,
  toleranceMin = 15,
): boolean {
  return (
    Math.abs(eventStartMin - ruleStartMin) <= toleranceMin &&
    Math.abs(eventEndMin - ruleEndMin) <= toleranceMin
  );
}

export function formatDateIso(dt: DateTime): string {
  return dt.toISODate() ?? dt.toFormat("yyyy-MM-dd");
}
