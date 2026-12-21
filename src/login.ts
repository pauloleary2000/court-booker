import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import { chromium } from "playwright";
import type { AppConfig } from "./types.js";
import { log } from "./logger.js";
import type { ProfileContext } from "./profiles.js";

export function storageStatePath(profile: ProfileContext): string {
  return join(profile.dataDir, "storage-state.json");
}

/** Same directory used by interactive `npm run login`. */
export function chromeUserDataDir(profile: ProfileContext): string {
  return join(profile.dataDir, "pw-chrome-profile");
}

export function shouldUsePersistentProfile(): boolean {
  if (process.env.PERSISTENT_PROFILE === "true") return true;
  if (process.env.PERSISTENT_PROFILE === "false") return false;
  // Default on for Mac host + system Chrome (best Cloudflare odds)
  return (
    process.platform === "darwin" && process.env.USE_SYSTEM_CHROME !== "false"
  );
}

export function shouldRunHeadless(): boolean {
  if (process.env.HEADLESS === "false") return false;
  if (process.env.HEADLESS === "true") return true;
  // Persistent Mac sessions default to headed
  if (shouldUsePersistentProfile() && process.platform === "darwin") return false;
  return true;
}

function useSystemChrome(): boolean {
  return (
    process.env.USE_SYSTEM_CHROME === "true" ||
    process.env.PLAYWRIGHT_CHANNEL === "chrome" ||
    (process.platform === "darwin" && process.env.USE_SYSTEM_CHROME !== "false")
  );
}

export interface BrowserSession {
  context: BrowserContext;
  browser: Browser | null;
  close: () => Promise<void>;
}

/** One persistent Chrome profile can only be open once — serialize sessions. */
const profileLocks = new Map<string, Promise<void>>();

/**
 * Launch a browser session for a profile (persistent Chrome when enabled).
 * Holds a per-profile lock until session.close() so refresh/booking never
 * fight over the same Chrome user-data-dir.
 */
export async function openSession(
  profile: ProfileContext,
): Promise<BrowserSession> {
  const prev = profileLocks.get(profile.id) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  profileLocks.set(
    profile.id,
    prev.then(() => gate).catch(() => gate),
  );
  await prev.catch(() => undefined);

  try {
    const session = await openSessionUnlocked(profile);
    const innerClose = session.close;
    let closed = false;
    session.close = async () => {
      if (closed) return;
      closed = true;
      try {
        await innerClose();
      } finally {
        release();
      }
    };
    return session;
  } catch (err) {
    release();
    throw err;
  }
}

async function openSessionUnlocked(
  profile: ProfileContext,
): Promise<BrowserSession> {
  const headless = shouldRunHeadless();
  const systemChrome = useSystemChrome();
  const proxyServer = process.env.PROXY_SERVER?.trim();
  const commonArgs = [
    "--disable-dev-shm-usage",
    "--no-sandbox",
    "--disable-blink-features=AutomationControlled",
  ];

  if (proxyServer) {
    log.info("Browser using proxy", { proxyServer });
  }

  if (shouldUsePersistentProfile()) {
    const userDataDir = chromeUserDataDir(profile);
    mkdirSync(userDataDir, { recursive: true });
    const statePath = storageStatePath(profile);
    // Seed cookies from storage-state only when the profile is still empty
    const profileHasCookies =
      existsSync(join(userDataDir, "Default", "Cookies")) ||
      existsSync(join(userDataDir, "Cookies"));
    const seedState = existsSync(statePath) && !profileHasCookies;
    log.info("Launching persistent Chrome", {
      profileId: profile.id,
      userDataDir,
      headless,
      channel: systemChrome ? "chrome" : "chromium",
      seedStorageState: seedState,
    });

    const context = await chromium.launchPersistentContext(userDataDir, {
      headless,
      ...(systemChrome ? { channel: "chrome" as const } : {}),
      ...(proxyServer ? { proxy: { server: proxyServer } } : {}),
      ...(seedState ? { storageState: statePath } : {}),
      viewport: { width: 1280, height: 900 },
      locale: "en-US",
      timezoneId: process.env.TZ || "America/New_York",
      args: commonArgs,
      ignoreDefaultArgs: ["--enable-automation"],
    });

    return {
      context,
      browser: context.browser(),
      close: async () => {
        await context.close().catch(() => undefined);
      },
    };
  }

  log.info("Launching ephemeral browser", {
    profileId: profile.id,
    headless,
    channel: systemChrome ? "chrome" : "chromium",
  });

  const browser = await chromium.launch({
    headless,
    ...(systemChrome ? { channel: "chrome" as const } : {}),
    ...(proxyServer ? { proxy: { server: proxyServer } } : {}),
    args: commonArgs,
    ignoreDefaultArgs: ["--enable-automation"],
  });

  const context = await createContext(browser, profile);
  return {
    context,
    browser,
    close: async () => {
      await context.close().catch(() => undefined);
      await browser.close().catch(() => undefined);
    },
  };
}

/** @deprecated Prefer openSession() for booking / credential flows. */
export async function launchBrowser(): Promise<Browser> {
  const headless = shouldRunHeadless();
  const systemChrome = useSystemChrome();
  const proxyServer = process.env.PROXY_SERVER?.trim();
  if (proxyServer) {
    log.info("Launching browser via proxy", { proxyServer });
  }
  return chromium.launch({
    headless,
    ...(systemChrome ? { channel: "chrome" as const } : {}),
    ...(proxyServer ? { proxy: { server: proxyServer } } : {}),
    args: [
      "--disable-dev-shm-usage",
      "--no-sandbox",
      "--disable-blink-features=AutomationControlled",
    ],
    ignoreDefaultArgs: ["--enable-automation"],
  });
}

export async function createContext(
  browser: Browser,
  profile: ProfileContext,
): Promise<BrowserContext> {
  const state = storageStatePath(profile);
  const proxyServer = process.env.PROXY_SERVER?.trim();
  const options = {
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/121.0.0.0 Safari/537.36",
    viewport: { width: 1280, height: 900 },
    locale: "en-US",
    timezoneId: process.env.TZ || "America/New_York",
    ...(proxyServer ? { proxy: { server: proxyServer } } : {}),
  };
  if (existsSync(state)) {
    return browser.newContext({ ...options, storageState: state });
  }
  return browser.newContext(options);
}

export async function saveStorageState(
  context: BrowserContext,
  profile: ProfileContext,
): Promise<void> {
  mkdirSync(profile.dataDir, { recursive: true });
  await context.storageState({ path: storageStatePath(profile) });
}

async function looksLoggedIn(page: Page): Promise<boolean> {
  const url = page.url().toLowerCase();
  if (!url.includes("courtreserve.com")) return false;
  if (await isCloudflareChallenge(page)) return false;
  if (url.includes("/account/login") || url.includes("/login?")) return false;

  if (
    /\/online\/(calendar|events|bookings|members|payments|reservations|myaccount)/i.test(
      url,
    )
  ) {
    return true;
  }

  return page
    .locator(
      [
        'a:has-text("Log Out")',
        'a:has-text("Logout")',
        'button:has-text("Log Out")',
        '[href*="LogOff"]',
        '[href*="Logout"]',
        'a:has-text("My Bookings")',
        ".member-name",
        "#memberDropdown",
        ".fc-toolbar",
      ].join(", "),
    )
    .first()
    .isVisible()
    .catch(() => false);
}

export async function isCloudflareChallenge(page: Page): Promise<boolean> {
  const title = (await page.title().catch(() => "")).toLowerCase();
  const body = ((await page.locator("body").innerText().catch(() => "")) || "")
    .toLowerCase();
  return (
    title.includes("just a moment") ||
    body.includes("performing security verification") ||
    body.includes("cf-turnstile") ||
    body.includes("verify you are not a bot") ||
    (await page
      .locator(
        'input[name="cf-turnstile-response"], #challenge-form, iframe[src*="challenges.cloudflare"]',
      )
      .count()) > 0
  );
}

/** Wait for Cloudflare to clear (longer when headed so Turnstile can finish). */
async function waitOutCloudflare(page: Page): Promise<boolean> {
  const headless = shouldRunHeadless();
  const maxMs = headless ? 8_000 : 45_000;
  const start = Date.now();
  while (Date.now() - start < maxMs) {
    if (!(await isCloudflareChallenge(page))) return true;
    await page.waitForTimeout(headless ? 1500 : 2000);
  }
  return !(await isCloudflareChallenge(page));
}

export class LoginBlockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LoginBlockedError";
  }
}

export async function ensureLoggedIn(
  page: Page,
  config: AppConfig,
  credentials: { email: string; password: string },
): Promise<void> {
  await page.goto(config.calendarUrl, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);

  if (await isCloudflareChallenge(page)) {
    log.info("Cloudflare challenge detected — waiting for clearance");
    const cleared = await waitOutCloudflare(page);
    if (!cleared) {
      throw new LoginBlockedError(
        "Cloudflare bot check blocked the browser before login. Re-run ./scripts/chrome-login.sh --profile <id> with headed Chrome, or keep PERSISTENT_PROFILE=true HEADLESS=false on the Mac host.",
      );
    }
  }

  if (await looksLoggedIn(page)) {
    log.info("Already logged in (session reuse)");
    return;
  }

  const loginLink = page
    .locator('a:has-text("LOG IN"), a:has-text("Log In"), a:has-text("Login")')
    .first();
  if (await loginLink.isVisible().catch(() => false)) {
    await loginLink.click();
    await page.waitForLoadState("domcontentloaded");
  } else if (!page.url().toLowerCase().includes("login")) {
    await page.goto(config.loginUrl, { waitUntil: "domcontentloaded" });
  }

  if (await isCloudflareChallenge(page)) {
    log.info("Cloudflare on login page — waiting for clearance");
    const cleared = await waitOutCloudflare(page);
    if (!cleared) {
      throw new LoginBlockedError(
        "Cloudflare bot check blocked the CourtReserve login page.",
      );
    }
  }

  if (await looksLoggedIn(page)) {
    log.info("Already logged in after CF clearance");
    return;
  }

  log.info("Logging in to CourtReserve member portal");

  const email = page
    .locator(
      'input[type="email"], input[name="Email"], input[name="Username"], input[name="UserName"], input#Email, input#Username, input#UserName',
    )
    .first();
  const password = page
    .locator(
      'input[type="password"], input[name="Password"], input#Password',
    )
    .first();

  try {
    await email.waitFor({ state: "visible", timeout: 20000 });
  } catch {
    if (await isCloudflareChallenge(page)) {
      throw new LoginBlockedError(
        "Cloudflare bot check blocked the login form.",
      );
    }
    throw new Error("Login form not found on CourtReserve page.");
  }
  await email.fill(credentials.email);
  if (await password.isVisible().catch(() => false)) {
    await password.fill(credentials.password);
  }

  const submit = page
    .locator(
      [
        'button:has-text("Continue")',
        'button[type="submit"]',
        'input[type="submit"]',
        'button:has-text("Log In")',
        'button:has-text("Login")',
        'button:has-text("Sign In")',
      ].join(", "),
    )
    .first();
  await submit.click();
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(2000);

  const codeInput = page
    .locator(
      'input[name*="Code"], input[name*="code"], input[placeholder*="Code"], input[aria-label*="Code"], input#Code',
    )
    .first();
  if (await codeInput.isVisible().catch(() => false)) {
    throw new Error(
      "CourtReserve is asking for a verification code. Complete that in the interactive login window (Request a Code / enter the code), then re-check.",
    );
  }

  if (!(await looksLoggedIn(page))) {
    const stillOnLogin =
      page.url().toLowerCase().includes("login") ||
      (await email.isVisible().catch(() => false));
    if (stillOnLogin) {
      throw new Error(
        "Login failed — still on login page. Check credentials, or use Request a Code if password Continue hangs.",
      );
    }
  }

  log.info("Login succeeded");
}
