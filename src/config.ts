import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import type { AppConfig, ProgramRule, Weekday } from "./types.js";

const WEEKDAYS: Weekday[] = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

function requireString(value: unknown, field: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error(`Config missing or invalid string: ${field}`);
  }
  return value.trim();
}

function requireNumber(value: unknown, field: string): number {
  if (typeof value !== "number" || Number.isNaN(value)) {
    throw new Error(`Config missing or invalid number: ${field}`);
  }
  return value;
}

function parseTime(value: string, field: string): string {
  if (!/^\d{2}:\d{2}$/.test(value)) {
    throw new Error(`Invalid time for ${field}: ${value} (expected HH:mm)`);
  }
  return value;
}

function parseProgram(raw: unknown, index: number): ProgramRule {
  if (!raw || typeof raw !== "object") {
    throw new Error(`programs[${index}] must be an object`);
  }
  const p = raw as Record<string, unknown>;
  const name = requireString(p.name, `programs[${index}].name`);
  if (!Array.isArray(p.weekdays) || p.weekdays.length === 0) {
    throw new Error(`programs[${index}].weekdays must be a non-empty array`);
  }
  const weekdays = p.weekdays.map((d, i) => {
    const day = String(d);
    if (!WEEKDAYS.includes(day as Weekday)) {
      throw new Error(`programs[${index}].weekdays[${i}] invalid: ${day}`);
    }
    return day as Weekday;
  });

  return {
    name,
    weekdays,
    startTime: parseTime(
      requireString(p.startTime, `programs[${index}].startTime`),
      `programs[${index}].startTime`,
    ),
    endTime: parseTime(
      requireString(p.endTime, `programs[${index}].endTime`),
      `programs[${index}].endTime`,
    ),
    bookAllMatches: p.bookAllMatches !== false,
  };
}

export function loadConfig(configPath?: string): AppConfig {
  const path = resolve(
    configPath ?? process.env.CONFIG_PATH ?? "./config/programs.yaml",
  );
  const raw = parseYaml(readFileSync(path, "utf8")) as Record<string, unknown>;

  if (!Array.isArray(raw.programs) || raw.programs.length === 0) {
    throw new Error("Config must include a non-empty programs list");
  }

  return {
    orgId: requireString(raw.orgId, "orgId"),
    calendarUrl: requireString(raw.calendarUrl, "calendarUrl"),
    eventsListUrl:
      typeof raw.eventsListUrl === "string" && raw.eventsListUrl.trim()
        ? raw.eventsListUrl.trim()
        : `https://app.courtreserve.com/Online/Events/List/${requireString(raw.orgId, "orgId")}`,
    loginUrl: requireString(raw.loginUrl, "loginUrl"),
    timezone: requireString(raw.timezone, "timezone"),
    bookingWindowDays: requireNumber(raw.bookingWindowDays, "bookingWindowDays"),
    windowOpenTime: parseTime(
      requireString(raw.windowOpenTime, "windowOpenTime"),
      "windowOpenTime",
    ),
    burstDurationMinutes: requireNumber(
      raw.burstDurationMinutes,
      "burstDurationMinutes",
    ),
    burstIntervalSeconds: requireNumber(
      raw.burstIntervalSeconds,
      "burstIntervalSeconds",
    ),
    idleIntervalMinutes: requireNumber(
      raw.idleIntervalMinutes,
      "idleIntervalMinutes",
    ),
    joinWaitlist: Boolean(raw.joinWaitlist),
    attemptPayment: raw.attemptPayment !== false,
    programs: raw.programs.map(parseProgram),
  };
}

/** @deprecated Prefer getProfileCredentials(profile) from profiles.ts */
export function getCredentials(): { email: string; password: string } {
  const email = process.env.COURTRESERVE_EMAIL?.trim();
  const password = process.env.COURTRESERVE_PASSWORD;
  if (!email || !password) {
    throw new Error(
      "Set COURTRESERVE_EMAIL and COURTRESERVE_PASSWORD in the environment or .env",
    );
  }
  return { email, password };
}
