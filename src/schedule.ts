import { DateTime } from "luxon";
import type { AppConfig } from "./types.js";
import type { ProfileContext } from "./profiles.js";
import {
  isProgramEnabled,
  loadSelections,
  shouldBookOccurrence,
} from "./selections.js";
import {
  formatDateIso,
  nextWindowOpen,
  nowInTz,
  programsForDate,
  weekdayName,
} from "./time.js";

export interface ScheduledBooking {
  /** When the booker will attempt registration */
  attemptAt: string;
  /** Club-local play date that enters the window at attemptAt */
  playDate: string;
  playWeekday: string;
  programs: Array<{
    name: string;
    startTime: string;
    endTime: string;
    enabled: boolean;
  }>;
  /** True if at least one enabled program will be attempted */
  willRun: boolean;
}

/**
 * Next N window-open attempts and which selected programs they cover.
 */
export function upcomingSchedule(
  config: AppConfig,
  profile: ProfileContext,
  count = 6,
): ScheduledBooking[] {
  const selections = loadSelections(config, profile);
  const now = nowInTz(config.timezone);
  const items: ScheduledBooking[] = [];

  let cursor = nextWindowOpen(config, now);

  for (let i = 0; i < count * 3 && items.length < count; i++) {
    const playDate = cursor.startOf("day").plus({ days: config.bookingWindowDays });
    const rules = programsForDate(config, playDate);
    const programs = rules.map((r) => {
      const enabled =
        isProgramEnabled(selections, r.name) &&
        shouldBookOccurrence(
          selections,
          r.name,
          formatDateIso(playDate),
          r.startTime,
        );
      return {
        name: r.name,
        startTime: r.startTime,
        endTime: r.endTime,
        enabled,
      };
    });

    const enabledPrograms = programs.filter((p) => p.enabled);
    if (programs.length > 0) {
      items.push({
        attemptAt: cursor.toISO() ?? cursor.toString(),
        playDate: formatDateIso(playDate),
        playWeekday: weekdayName(playDate),
        programs,
        willRun: enabledPrograms.length > 0,
      });
    }

    cursor = cursor.plus({ days: 1 }).set({
      hour: Number(config.windowOpenTime.split(":")[0]),
      minute: Number(config.windowOpenTime.split(":")[1]),
      second: 0,
      millisecond: 0,
    });
  }

  return items;
}

export function nextScheduledBooking(
  config: AppConfig,
  profile: ProfileContext,
): ScheduledBooking | null {
  return upcomingSchedule(config, profile, 1)[0] ?? null;
}

/** Human countdown helper for API consumers */
export function msUntilAttempt(attemptAtIso: string, timezone: string): number {
  const attempt = DateTime.fromISO(attemptAtIso, { zone: timezone });
  return Math.max(0, attempt.toMillis() - nowInTz(timezone).toMillis());
}
