import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
} from "node:fs";
import { dirname, join, resolve } from "node:path";
import { parse as parseYaml } from "yaml";
import { getDataDir, log } from "./logger.js";

export interface ProfileDef {
  id: string;
  name: string;
  enabled: boolean;
  emailEnv: string;
  passwordEnv: string;
}

/** Resolved profile with on-disk data directory. */
export interface ProfileContext extends ProfileDef {
  dataDir: string;
}

const LEGACY_FILES = [
  "storage-state.json",
  "selections.json",
  "credentials-status.json",
  "last-run.json",
  "dashboard-cache.json",
] as const;

function profilesConfigPath(): string {
  const programsPath = resolve(
    process.env.CONFIG_PATH ?? "./config/programs.yaml",
  );
  return (
    process.env.PROFILES_PATH?.trim() ||
    join(dirname(programsPath), "profiles.yaml")
  );
}

function parseProfile(raw: unknown, index: number): ProfileDef {
  if (!raw || typeof raw !== "object") {
    throw new Error(`profiles[${index}] must be an object`);
  }
  const p = raw as Record<string, unknown>;
  const id = String(p.id ?? "").trim();
  if (!id || !/^[a-zA-Z0-9_-]+$/.test(id)) {
    throw new Error(
      `profiles[${index}].id must be alphanumeric/underscore/dash`,
    );
  }
  const name = String(p.name ?? id).trim() || id;
  const emailEnv = String(p.emailEnv ?? "").trim();
  const passwordEnv = String(p.passwordEnv ?? "").trim();
  if (!emailEnv || !passwordEnv) {
    throw new Error(
      `profiles[${index}] (${id}) needs emailEnv and passwordEnv`,
    );
  }
  return {
    id,
    name,
    enabled: p.enabled !== false,
    emailEnv,
    passwordEnv,
  };
}

function legacyDefaultProfile(): ProfileDef {
  return {
    id: "default",
    name: "Default",
    enabled: true,
    emailEnv: "COURTRESERVE_EMAIL",
    passwordEnv: "COURTRESERVE_PASSWORD",
  };
}

export function loadProfileDefs(): ProfileDef[] {
  const path = profilesConfigPath();
  if (!existsSync(path)) {
    return [legacyDefaultProfile()];
  }
  const raw = parseYaml(readFileSync(path, "utf8")) as Record<string, unknown>;
  if (!Array.isArray(raw.profiles) || raw.profiles.length === 0) {
    return [legacyDefaultProfile()];
  }
  const defs = raw.profiles.map(parseProfile);
  const ids = new Set<string>();
  for (const d of defs) {
    if (ids.has(d.id)) throw new Error(`Duplicate profile id: ${d.id}`);
    ids.add(d.id);
  }
  return defs;
}

export function profileDataDir(profileId: string): string {
  const dir = join(getDataDir(), "profiles", profileId);
  mkdirSync(dir, { recursive: true });
  return dir;
}

export function toProfileContext(def: ProfileDef): ProfileContext {
  return { ...def, dataDir: profileDataDir(def.id) };
}

export function loadProfiles(): ProfileContext[] {
  migrateLegacyProfileData();
  return loadProfileDefs().map(toProfileContext);
}

export function enabledProfiles(): ProfileContext[] {
  return loadProfiles().filter((p) => p.enabled);
}

export function getProfile(id: string): ProfileContext {
  const profiles = loadProfiles();
  const found = profiles.find((p) => p.id === id);
  if (!found) {
    throw new Error(
      `Unknown profile "${id}". Known: ${profiles.map((p) => p.id).join(", ")}`,
    );
  }
  return found;
}

export function resolveProfileId(
  requested: string | null | undefined,
): ProfileContext {
  const profiles = loadProfiles();
  if (requested?.trim()) {
    return getProfile(requested.trim());
  }
  return profiles.find((p) => p.enabled) ?? profiles[0];
}

export function getProfileCredentials(
  profile: ProfileDef,
): { email: string; password: string } {
  const email = process.env[profile.emailEnv]?.trim();
  const password = process.env[profile.passwordEnv];
  if (!email || !password) {
    throw new Error(
      `Set ${profile.emailEnv} and ${profile.passwordEnv} in the environment or .env (profile "${profile.id}")`,
    );
  }
  return { email, password };
}

/** Move pre-profile root data files into data/profiles/default/. */
export function migrateLegacyProfileData(): void {
  const root = getDataDir();
  const defaultDir = join(root, "profiles", "default");
  let moved = false;

  for (const file of LEGACY_FILES) {
    const from = join(root, file);
    const to = join(defaultDir, file);
    if (!existsSync(from) || existsSync(to)) continue;
    mkdirSync(defaultDir, { recursive: true });
    try {
      renameSync(from, to);
      moved = true;
    } catch {
      copyFileSync(from, to);
      moved = true;
    }
  }

  if (moved) {
    log.info("Migrated legacy data into data/profiles/default");
  }
}
