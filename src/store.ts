import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunSummary } from "./types.js";
import { getDataDir } from "./logger.js";

export type EventStatus =
  | "booked"
  | "available"
  | "opens_later"
  | "full"
  | "waitlisted"
  | "selected"
  | "unknown";

export interface DashboardEvent {
  id: string;
  program: string;
  title: string;
  date: string;
  weekday: string;
  startTime: string;
  endTime: string;
  status: EventStatus;
  detail?: string;
  selected: boolean;
}

export interface DashboardCache {
  refreshedAt: string | null;
  events: DashboardEvent[];
  booked: DashboardEvent[];
  lastRun: RunSummary | null;
  refreshError?: string;
}

function cachePath(): string {
  return join(getDataDir(), "dashboard-cache.json");
}

function lastRunPath(): string {
  return join(getDataDir(), "last-run.json");
}

export function emptyCache(): DashboardCache {
  return {
    refreshedAt: null,
    events: [],
    booked: [],
    lastRun: null,
  };
}

export function loadCache(): DashboardCache {
  const path = cachePath();
  if (!existsSync(path)) return emptyCache();
  try {
    return { ...emptyCache(), ...JSON.parse(readFileSync(path, "utf8")) };
  } catch {
    return emptyCache();
  }
}

export function saveCache(cache: DashboardCache): void {
  mkdirSync(getDataDir(), { recursive: true });
  writeFileSync(cachePath(), JSON.stringify(cache, null, 2));
}

export function saveLastRun(summary: RunSummary): void {
  mkdirSync(getDataDir(), { recursive: true });
  writeFileSync(lastRunPath(), JSON.stringify(summary, null, 2));
  const cache = loadCache();
  cache.lastRun = summary;
  // Promote successful bookings into booked list
  for (const r of summary.results) {
    if (r.outcome === "booked" || r.outcome === "already_registered") {
      const id = `${r.date}|${r.program}|unknown`;
      const existing = cache.booked.find(
        (b) => b.date === r.date && b.program === r.program,
      );
      if (!existing) {
        cache.booked.push({
          id,
          program: r.program,
          title: r.title,
          date: r.date,
          weekday: "",
          startTime: "",
          endTime: "",
          status: "booked",
          detail: r.detail,
          selected: true,
        });
      }
      for (const ev of cache.events) {
        if (ev.date === r.date && ev.program === r.program) {
          ev.status = "booked";
        }
      }
    }
  }
  saveCache(cache);
}

export function loadLastRun(): RunSummary | null {
  if (!existsSync(lastRunPath())) return null;
  try {
    return JSON.parse(readFileSync(lastRunPath(), "utf8")) as RunSummary;
  } catch {
    return null;
  }
}
