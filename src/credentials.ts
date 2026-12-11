import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { AppConfig } from "./types.js";
import { getCredentials } from "./config.js";
import { getDataDir, log } from "./logger.js";
import {
  createContext,
  ensureLoggedIn,
  launchBrowser,
  saveStorageState,
} from "./login.js";

export type CredentialLevel = "green" | "yellow" | "red";

export interface CredentialsStatus {
  level: CredentialLevel;
  label: string;
  detail: string;
  emailMasked: string | null;
  checkedAt: string | null;
  checking: boolean;
}

function statusPath(): string {
  return join(getDataDir(), "credentials-status.json");
}

function maskEmail(email: string): string {
  const [user, domain] = email.split("@");
  if (!domain) return "***";
  const keep = user.slice(0, Math.min(2, user.length));
  return `${keep}***@${domain}`;
}

function missingStatus(): CredentialsStatus {
  return {
    level: "yellow",
    label: "Not configured",
    detail: "Set COURTRESERVE_EMAIL and COURTRESERVE_PASSWORD in .env",
    emailMasked: null,
    checkedAt: null,
    checking: false,
  };
}

export function loadCredentialsStatus(): CredentialsStatus {
  try {
    getCredentials();
  } catch {
    return missingStatus();
  }

  if (!existsSync(statusPath())) {
    let emailMasked: string | null = null;
    try {
      emailMasked = maskEmail(getCredentials().email);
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
    };
  }

  try {
    const raw = JSON.parse(readFileSync(statusPath(), "utf8")) as CredentialsStatus;
    return { ...raw, checking: false };
  } catch {
    return {
      level: "yellow",
      label: "Unknown",
      detail: "Could not read last credential check",
      emailMasked: null,
      checkedAt: null,
      checking: false,
    };
  }
}

export function saveCredentialsStatus(status: CredentialsStatus): void {
  mkdirSync(getDataDir(), { recursive: true });
  const { checking: _checking, ...rest } = status;
  writeFileSync(statusPath(), JSON.stringify({ ...rest, checking: false }, null, 2));
}

export function markCredentialsChecking(): CredentialsStatus {
  const current = loadCredentialsStatus();
  return {
    ...current,
    checking: true,
    label: "Checking…",
    detail: "Signing in to CourtReserve to verify credentials",
  };
}

function sessionFileStatus(emailMasked: string | null): CredentialsStatus | null {
  try {
    const path = join(getDataDir(), "storage-state.json");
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
        detail: "Saved login expired — run npm run login again",
        emailMasked,
        checkedAt: new Date().toISOString(),
        checking: false,
      };
    }
    return {
      level: "green",
      label: "Session saved",
      detail: "Auth cookie present on disk (use Mac host booker if Podman hits Cloudflare)",
      emailMasked,
      checkedAt: new Date().toISOString(),
      checking: false,
    };
  } catch {
    return null;
  }
}

export async function verifyCredentials(config: AppConfig): Promise<CredentialsStatus> {
  let emailMasked: string | null = null;
  try {
    emailMasked = maskEmail(getCredentials().email);
  } catch {
    const status = missingStatus();
    saveCredentialsStatus(status);
    return status;
  }

  let browser: Awaited<ReturnType<typeof launchBrowser>> | null = null;
  try {
    browser = await launchBrowser();
    const credentials = getCredentials();
    const context = await createContext(browser);
    const page = await context.newPage();
    await ensureLoggedIn(page, config, credentials);
    await saveStorageState(context);
    await context.close();

    const status: CredentialsStatus = {
      level: "green",
      label: "Connected",
      detail: "Live login succeeded",
      emailMasked,
      checkedAt: new Date().toISOString(),
      checking: false,
    };
    saveCredentialsStatus(status);
    log.info("Credential check passed", { emailMasked });
    return status;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const blocked =
      err instanceof Error &&
      (err.name === "LoginBlockedError" || /cloudflare|bot check/i.test(message));
    const placeholder = /example\.com$/i.test(emailMasked ?? "");
    const launchFailed = /browserType\.launch|Target page, context or browser has been closed/i.test(
      message,
    );

    // Prefer a valid saved session over a failed live probe
    const fromFile = sessionFileStatus(emailMasked);
    if (fromFile?.level === "green" && (blocked || launchFailed)) {
      const status: CredentialsStatus = {
        ...fromFile,
        detail: blocked
          ? "Saved session OK. Live check hit Cloudflare/tunnel issue — ensure host proxy is running (./scripts/install-host-proxy-launchagent.sh) or use ./scripts/run-host.sh."
          : "Saved session OK (live browser launch failed in this environment).",
      };
      saveCredentialsStatus(status);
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
        ? "Update .env with your real CourtReserve email/password, then recreate the container"
        : message,
      emailMasked,
      checkedAt: new Date().toISOString(),
      checking: false,
    };
    saveCredentialsStatus(status);
    log.warn("Credential check failed", { detail: status.detail, level: status.level });
    return status;
  } finally {
    if (browser) await browser.close().catch(() => undefined);
  }
}

/** Update status after another flow already logged in (or failed). */
export function recordCredentialsResult(
  ok: boolean,
  detail: string,
): CredentialsStatus {
  let emailMasked: string | null = null;
  try {
    emailMasked = maskEmail(getCredentials().email);
  } catch {
    const status = missingStatus();
    saveCredentialsStatus(status);
    return status;
  }

  const status: CredentialsStatus = {
    level: ok ? "green" : "red",
    label: ok ? "Connected" : "Login failed",
    detail,
    emailMasked,
    checkedAt: new Date().toISOString(),
    checking: false,
  };
  saveCredentialsStatus(status);
  return status;
}
