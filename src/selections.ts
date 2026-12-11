import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "./types.js";
import type { ProfileContext } from "./profiles.js";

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

function selectionsPath(profile: ProfileContext): string {
  return join(profile.dataDir, "selections.json");
}

export function defaultSelections(config: AppConfig): Selections {
  const programs: Record<string, boolean> = {};
  for (const p of config.programs) {
    programs[p.name] = true;
  }
  return { programs, events: {}, updatedAt: new Date().toISOString() };
}

export function loadSelections(
  config: AppConfig,
  profile: ProfileContext,
): Selections {
  const path = selectionsPath(profile);
  const defaults = defaultSelections(config);
  if (!existsSync(path)) return defaults;

  try {
    const raw = JSON.parse(readFileSync(path, "utf8")) as Partial<Selections>;
    const programs = { ...defaults.programs, ...(raw.programs ?? {}) };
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

export function saveSelections(
  selections: Selections,
  profile: ProfileContext,
): void {
  mkdirSync(profile.dataDir, { recursive: true });
  selections.updatedAt = new Date().toISOString();
  writeFileSync(selectionsPath(profile), JSON.stringify(selections, null, 2));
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
