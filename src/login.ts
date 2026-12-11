import { existsSync } from "node:fs";
import { join } from "node:path";
import type { Browser, BrowserContext, Page } from "playwright";
import { chromium } from "playwright";
import type { AppConfig } from "./types.js";
import { getDataDir, log } from "./logger.js";

export function storageStatePath(): string {
  return join(getDataDir(), "storage-state.json");
}

export async function launchBrowser(): Promise<Browser> {
  const headless = process.env.HEADLESS !== "false";
  // Prefer system Chrome on Mac host only (not inside Linux containers)
  const useSystemChrome =
    process.env.USE_SYSTEM_CHROME === "true" ||
    process.env.PLAYWRIGHT_CHANNEL === "chrome" ||
    (process.platform === "darwin" && process.env.USE_SYSTEM_CHROME !== "false");
  const proxyServer = process.env.PROXY_SERVER?.trim();
  if (proxyServer) {
    log.info("Launching browser via proxy", { proxyServer });
  }
  return chromium.launch({
    headless,
    ...(useSystemChrome ? { channel: "chrome" as const } : {}),
    ...(proxyServer ? { proxy: { server: proxyServer } } : {}),
    args: [
      "--disable-dev-shm-usage",
      "--no-sandbox",
      "--disable-blink-features=AutomationControlled",
    ],
    ignoreDefaultArgs: ["--enable-automation"],
  });
}

export async function createContext(browser: Browser): Promise<BrowserContext> {
  const state = storageStatePath();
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

export async function saveStorageState(context: BrowserContext): Promise<void> {
  await context.storageState({ path: storageStatePath() });
}

function looksLoggedIn(page: Page): Promise<boolean> {
  return page
    .locator(
      [
        'a:has-text("Log Out")',
        'a:has-text("Logout")',
        'button:has-text("Log Out")',
        '[href*="LogOff"]',
        '[href*="Logout"]',
        ".member-name",
        "#memberDropdown",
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
    (await page.locator('input[name="cf-turnstile-response"], #challenge-form, iframe[src*="challenges.cloudflare"]').count()) > 0
  );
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
    // Give Turnstile a short chance to clear for warmer sessions
    await page.waitForTimeout(5000);
  }
  if (await isCloudflareChallenge(page)) {
    throw new LoginBlockedError(
      "Cloudflare bot check blocked the browser before login. Try again, or run with a warmer session.",
    );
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
    await page.waitForTimeout(5000);
  }
  if (await isCloudflareChallenge(page)) {
    throw new LoginBlockedError(
      "Cloudflare bot check blocked the CourtReserve login page.",
    );
  }

  log.info("Logging in to CourtReserve member portal");

  const email = page.locator(
    'input[type="email"], input[name="Email"], input[name="Username"], input[name="UserName"], input#Email, input#Username, input#UserName',
  ).first();
  const password = page.locator(
    'input[type="password"], input[name="Password"], input#Password',
  ).first();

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

  // Newer member portal uses "Continue"; older uses "Log In"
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

  // Optional email/SMS code step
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
