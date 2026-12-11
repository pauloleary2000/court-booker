import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "./types.js";
import { log } from "./logger.js";
import {
  ensureLoggedIn,
  openSession,
  saveStorageState,
} from "./login.js";
import {
  getProfileCredentials,
  type ProfileContext,
} from "./profiles.js";

export type CredentialLevel = "green" | "yellow" | "red";

export interface CredentialsStatus {
  level: CredentialLevel;
  label: string;
  detail: string;
  emailMasked: string | null;
  checkedAt: string | null;
  checking: boolean;
  profileId?: string;
}

function statusPath(profile: ProfileContext): string {
  return join(profile.dataDir, "credentials-status.json");
}

function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!domain) return "***";
  const keep = user.slice(0, Math.min(2, user.length));
  return `${keep}***@${domain}`;
}

function missingStatus(profile: ProfileContext): CredentialsStatus {
  return {
    level: "yellow",
    label: "Not configured",
    detail: `Set ${profile.emailEnv} and ${profile.passwordEnv} in .env`,
    emailMasked: null,
    checkedAt: null,
    checking: false,
    profileId: profile.id,
  };
}

export function loadCredentialsStatus(
  profile: ProfileContext,
): CredentialsStatus {
  try {
    getProfileCredentials(profile);
  } catch {
    return missingStatus(profile);
  }

  if (!existsSync(statusPath(profile))) {
    let emailMasked: string | null = null;
    try {
      emailMasked = maskEmail(getProfileCredentials(profile).email);
    } catch {
      emailMasked = null;
    }
    return {
      level: "yellow",
      label: "Not checked",
      detail: "Credentials are set — run a check to verify login",
      emailMasked,
      checkedAt: null,
      checking: false,
      profileId: profile.id,
    };
  }

  try {
    const raw = JSON.parse(
      readFileSync(statusPath(profile), "utf8"),
    ) as CredentialsStatus;
    return { ...raw, checking: false, profileId: profile.id };
  } catch {
    return {
      level: "yellow",
      label: "Unknown",
      detail: "Could not read last credential check",
      emailMasked: null,
      checkedAt: null,
      checking: false,
      profileId: profile.id,
    };
  }
}

export function saveCredentialsStatus(
  status: CredentialsStatus,
  profile: ProfileContext,
): void {
  mkdirSync(profile.dataDir, { recursive: true });
  const { checking: _checking, ...rest } = status;
  writeFileSync(
    statusPath(profile),
    JSON.stringify(
      { ...rest, checking: false, profileId: profile.id },
      null,
      2,
    ),
  );
}

export function markCredentialsChecking(
  profile: ProfileContext,
): CredentialsStatus {
  const current = loadCredentialsStatus(profile);
  return {
    ...current,
    checking: true,
    label: "Checking…",
    detail: "Signing in to CourtReserve to verify credentials",
    profileId: profile.id,
  };
}

function sessionFileStatus(
  profile: ProfileContext,
  emailMasked: string | null,
): CredentialsStatus | null {
  try {
    const path = join(profile.dataDir, "storage-state.json");
    if (!existsSync(path)) return null;
    const data = JSON.parse(readFileSync(path, "utf8")) as {
      cookies?: Array<{ name: string; expires?: number }>;
    };
    const cookies = data.cookies ?? [];
    const auth = cookies.find((c) =>
      /\.AspNet\.ApplicationCookie|ApplicationCookie|auth/i.test(c.name),
    );
    if (!auth) return null;
    const now = Date.now() / 1000;
    if (auth.expires && auth.expires > 0 && auth.expires < now) {
      return {
        level: "yellow",
        label: "Session expired",
        detail: `Saved login expired — run npm run login -- --profile ${profile.id}`,
        emailMasked,
        checkedAt: new Date().toISOString(),
        checking: false,
        profileId: profile.id,
      };
    }
    return {
      level: "green",
      label: "Session saved",
      detail:
        "Auth cookie present on disk (use Mac host booker if Podman hits Cloudflare)",
      emailMasked,
      checkedAt: new Date().toISOString(),
      checking: false,
      profileId: profile.id,
    };
  } catch {
    return null;
  }
}

export async function verifyCredentials(
  config: AppConfig,
  profile: ProfileContext,
): Promise<CredentialsStatus> {
  let emailMasked: string | null = null;
  try {
    emailMasked = maskEmail(getProfileCredentials(profile).email);
  } catch {
    const status = missingStatus(profile);
    saveCredentialsStatus(status, profile);
    return status;
  }

  let session: Awaited<ReturnType<typeof openSession>> | null = null;
  try {
    session = await openSession(profile);
    const credentials = getProfileCredentials(profile);
    const page = session.context.pages()[0] ?? (await session.context.newPage());
    await ensureLoggedIn(page, config, credentials);
    await saveStorageState(session.context, profile);

    const status: CredentialsStatus = {
      level: "green",
      label: "Connected",
      detail: "Live login succeeded",
      emailMasked,
      checkedAt: new Date().toISOString(),
      checking: false,
      profileId: profile.id,
    };
    saveCredentialsStatus(status, profile);
    log.info("Credential check passed", {
      profileId: profile.id,
      emailMasked,
    });
    return status;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const blocked =
      err instanceof Error &&
      (err.name === "LoginBlockedError" ||
        /cloudflare|bot check/i.test(message));
    const placeholder = /example\.com$/i.test(emailMasked ?? "");
    const launchFailed =
      /browserType\.launch|Target page, context or browser has been closed|Failed to launch/i.test(
        message,
      );

    const fromFile = sessionFileStatus(profile, emailMasked);
    if (fromFile?.level === "green" && (blocked || launchFailed)) {
      const status: CredentialsStatus = {
        ...fromFile,
        detail: blocked
          ? "Saved session OK. Live check hit Cloudflare — on Mac use ./scripts/run-host.sh (headed persistent Chrome) or re-run ./scripts/chrome-login.sh --profile " +
            profile.id
          : "Saved session OK (live browser launch failed in this environment).",
      };
      saveCredentialsStatus(status, profile);
      return status;
    }

    const status: CredentialsStatus = {
      level: blocked || placeholder ? "yellow" : "red",
      label: blocked
        ? "Blocked"
        : placeholder
          ? "Placeholder credentials"
          : "Login failed",
      detail: placeholder
        ? `Update .env (${profile.emailEnv} / ${profile.passwordEnv}), then recreate the container`
        : message,
      emailMasked,
      checkedAt: new Date().toISOString(),
      checking: false,
      profileId: profile.id,
    };
    saveCredentialsStatus(status, profile);
    log.warn("Credential check failed", {
      profileId: profile.id,
      detail: status.detail,
      level: status.level,
    });
    return status;
  } finally {
    if (session) await session.close();
  }
}

export function recordCredentialsResult(
  ok: boolean,
  detail: string,
  profile: ProfileContext,
): CredentialsStatus {
  let emailMasked: string | null = null;
  try {
    emailMasked = maskEmail(getProfileCredentials(profile).email);
  } catch {
    const status = missingStatus(profile);
    saveCredentialsStatus(status, profile);
    return status;
  }

  const status: CredentialsStatus = {
    level: ok ? "green" : "red",
    label: ok ? "Connected" : "Login failed",
    detail,
    emailMasked,
    checkedAt: new Date().toISOString(),
    checking: false,
    profileId: profile.id,
  };
  saveCredentialsStatus(status, profile);
  return status;
}
