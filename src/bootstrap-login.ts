/**
 * Interactive login helper.
 *
 * Opens real Chrome (headed). You clear Cloudflare + log in yourself.
 * The script watches for a logged-in session (or you press Enter) and saves
 * data/storage-state.json for the container to reuse.
 *
 *   npm run login
 */
import { createInterface } from "node:readline";
import { join } from "node:path";
import { config as loadEnv } from "dotenv";
import { chromium, type BrowserContext, type Page } from "playwright";
import { loadConfig } from "./config.js";
import { recordCredentialsResult } from "./credentials.js";
import { getDataDir, log } from "./logger.js";
import { isCloudflareChallenge, storageStatePath } from "./login.js";

loadEnv();

function hasLoginForm(page: Page): Promise<boolean> {
  return page
    .locator(
      'input[type="password"], input[name="Password"], button:has-text("Continue"), button:has-text("Log In")',
    )
    .first()
    .isVisible()
    .catch(() => false);
}

async function hasAuthCookies(context: BrowserContext): Promise<boolean> {
  const cookies = await context.cookies("https://app.courtreserve.com");
  const names = cookies.map((c) => c.name.toLowerCase());
  return names.some(
    (n) =>
      n.includes("auth") ||
      n.includes("session") ||
      n.includes("aspxauth") ||
      n.includes("applicationcookie") ||
      n.includes("identity") ||
      n.includes("member") ||
      n.includes(".aspnet"),
  );
}

async function looksLoggedIn(page: Page, context: BrowserContext): Promise<boolean> {
  const url = page.url().toLowerCase();
  if (!url.includes("courtreserve.com")) return false;
  if (await isCloudflareChallenge(page)) return false;
  if (url.includes("/account/login") || url.includes("/login?")) return false;
  if (await hasLoginForm(page)) return false;

  // Strong URL signals for member portal pages
  const memberPath =
    /\/online\/(calendar|events|bookings|members|payments|reservations|myaccount)/i.test(
      url,
    );
  if (memberPath) return true;

  const markers = page.locator(
    [
      'a:has-text("Log Out")',
      'a:has-text("Logout")',
      'a:has-text("Sign Out")',
      '[href*="LogOff"]',
      '[href*="Logout"]',
      'a:has-text("My Bookings")',
      ".fc-toolbar",
      ".fc-view",
      "#scheduler",
      ".calendar",
    ].join(", "),
  );
  if (await markers.first().isVisible().catch(() => false)) return true;

  if (await hasAuthCookies(context)) {
    // Cookie present and not on login/CF page
    return !url.includes("login");
  }

  return false;
}

async function anyPageLoggedIn(context: BrowserContext): Promise<Page | null> {
  for (const page of context.pages()) {
    try {
      if (await looksLoggedIn(page, context)) return page;
    } catch {
      // page may be navigating
    }
  }
  return null;
}

async function saveSession(context: BrowserContext): Promise<void> {
  await context.storageState({ path: storageStatePath() });
  recordCredentialsResult(
    true,
    `Interactive login saved session to ${storageStatePath()}`,
  );
  log.info("Session saved", { path: storageStatePath() });
  console.log("\n✓ Session saved to", storageStatePath());
  console.log("  Recreate the container, then Check login in the UI.\n");
}

async function main(): Promise<void> {
  const config = loadConfig();
  const dataDir = getDataDir();
  const profileDir = join(dataDir, "pw-chrome-profile");

  console.log(`
========================================
 CourtReserve interactive login
========================================
1. Chrome will open to the club calendar.
2. Finish Cloudflare + login if asked.
3. Navigate to the events/calendar page while logged in.
4. Press ENTER in this terminal anytime to force-save the session.
========================================
`);

  const context = await chromium.launchPersistentContext(profileDir, {
    channel: "chrome",
    headless: false,
    viewport: { width: 1280, height: 900 },
    locale: "en-US",
    timezoneId: process.env.TZ || "America/New_York",
    args: ["--disable-blink-features=AutomationControlled"],
    ignoreDefaultArgs: ["--enable-automation"],
  });

  const page = context.pages()[0] ?? (await context.newPage());
  await page.goto(config.calendarUrl, { waitUntil: "domcontentloaded" });

  let forceSave = false;
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on("line", () => {
    forceSave = true;
    console.log("Force-save requested…");
  });
  console.log("Press ENTER here once you are on the logged-in calendar.\n");

  const deadline = Date.now() + 10 * 60_000;
  let lastNote = "";

  while (Date.now() < deadline) {
    if (forceSave) {
      await saveSession(context);
      rl.close();
      await context.close();
      return;
    }

    const loggedPage = await anyPageLoggedIn(context);
    if (loggedPage) {
      await saveSession(context);
      rl.close();
      await context.close();
      return;
    }

    const urls = context.pages().map((p) => p.url());
    const cookies = await context.cookies("https://app.courtreserve.com");
    const note = `Waiting… tabs=${urls.length} url=${urls[0] ?? "(none)"} cookies=${cookies.length}`;
    if (note !== lastNote) {
      log.info(note);
      lastNote = note;
    }

    await page.waitForTimeout(2000);
  }

  rl.close();
  await context.close();
  recordCredentialsResult(false, "Interactive login timed out after 10 minutes");
  throw new Error(
    "Timed out. Re-run npm run login, open the calendar while logged in, then press ENTER.",
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
