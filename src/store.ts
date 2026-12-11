import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { RunSummary } from "./types.js";
import type { ProfileContext } from "./profiles.js";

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

function cachePath(profile: ProfileContext): string {
  return join(profile.dataDir, "dashboard-cache.json");
}

function lastRunPath(profile: ProfileContext): string {
  return join(profile.dataDir, "last-run.json");
}

export function emptyCache(): DashboardCache {
  return {
    refreshedAt: null,
    events: [],
    booked: [],
    lastRun: null,
  };
}

export function loadCache(profile: ProfileContext): DashboardCache {
  const path = cachePath(profile);
  if (!existsSync(path)) return emptyCache();
  try {
    return { ...emptyCache(), ...JSON.parse(readFileSync(path, "utf8")) };
  } catch {
    return emptyCache();
  }
}

export function saveCache(cache: DashboardCache, profile: ProfileContext): void {
  mkdirSync(profile.dataDir, { recursive: true });
  writeFileSync(cachePath(profile), JSON.stringify(cache, null, 2));
}

export function saveLastRun(summary: RunSummary, profile: ProfileContext): void {
  mkdirSync(profile.dataDir, { recursive: true });
  writeFileSync(lastRunPath(profile), JSON.stringify(summary, null, 2));
  const cache = loadCache(profile);
  cache.lastRun = summary;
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
  saveCache(cache, profile);
}

export function loadLastRun(profile: ProfileContext): RunSummary | null {
  if (!existsSync(lastRunPath(profile))) return null;
  try {
    return JSON.parse(readFileSync(lastRunPath(profile), "utf8")) as RunSummary;
  } catch {
    return null;
  }
}
