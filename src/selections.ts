import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "./types.js";
import { getDataDir } from "./logger.js";

export interface Selections {
  /** Program name → auto-book enabled */
  programs: Record<string, boolean>;
  /** eventKey → book this specific occurrence (overrides when set) */
  events: Record<string, boolean>;
  updatedAt: string;
}

export function eventKey(date: string, program: string, startTime: string): string {
  return `${date}|${program}|${startTime}`;
}

function selectionsPath(): string {
  return join(getDataDir(), "selections.json");
}

export function defaultSelections(config: AppConfig): Selections {
  const programs: Record<string, boolean> = {};
  for (const p of config.programs) {
    programs[p.name] = true;
  }
  return { programs, events: {}, updatedAt: new Date().toISOString() };
}

export function loadSelections(config: AppConfig): Selections {
  const path = selectionsPath();
  const defaults = defaultSelections(config);
  if (!existsSync(path)) return defaults;

  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<Selections>;
    const programs = { ...defaults.programs, ...(raw.programs ?? {}) };
    // Drop unknown program keys; keep known ones
    for (const name of Object.keys(programs)) {
      if (!config.programs.some((p) => p.name === name)) delete programs[name];
    }
    for (const p of config.programs) {
      if (programs[p.name] === undefined) programs[p.name] = true;
    }
    return {
      programs,
      events: raw.events ?? {},
      updatedAt: raw.updatedAt ?? new Date().toISOString(),
    };
  } catch {
    return defaults;
  }
}

export function saveSelections(selections: Selections): void {
  mkdirSync(getDataDir(), { recursive: true });
  selections.updatedAt = new Date().toISOString();
  writeFileSync(selectionsPath(), JSON.stringify(selections, null, 2));
}

export function isProgramEnabled(selections: Selections, programName: string): boolean {
  return selections.programs[programName] !== false;
}

export function shouldBookOccurrence(
  selections: Selections,
  programName: string,
  date: string,
  startTime: string,
): boolean {
  if (!isProgramEnabled(selections, programName)) return false;
  const key = eventKey(date, programName, startTime);
  if (Object.prototype.hasOwnProperty.call(selections.events, key)) {
    return selections.events[key] === true;
  }
  return true;
}
