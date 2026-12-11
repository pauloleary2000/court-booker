/**
 * Interactive login helper.
 *
 * Opens real Chrome (headed). You clear Cloudflare + log in yourself.
 * The script watches for a logged-in session (or you press Enter) and saves
 * data/profiles/<id>/storage-state.json for the booker to reuse.
 *
 *   npm run login -- --profile default
 */
import { createInterface } from "node:readline";
import { join } from "node:path";
import { config as loadEnv } from "dotenv";
import { chromium, type BrowserContext, type Page } from "playwright";
import { loadConfig } from "./config.js";
import { recordCredentialsResult } from "./credentials.js";
import { log } from "./logger.js";
import { isCloudflareChallenge, storageStatePath } from "./login.js";
import {
  migrateLegacyProfileData,
  resolveProfileId,
  type ProfileContext,
} from "./profiles.js";

loadEnv();

function parseProfileArg(): string | undefined {
  const idx = process.argv.indexOf("--profile");
  if (idx >= 0 && process.argv[idx + 1]) return process.argv[idx + 1];
  return process.env.PROFILE_ID?.trim() || undefined;
}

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

async function saveSession(
  context: BrowserContext,
  profile: ProfileContext,
): Promise<void> {
  const path = storageStatePath(profile);
  await context.storageState({ path });
  recordCredentialsResult(
    true,
    `Interactive login saved session to ${path}`,
    profile,
  );
  log.info("Session saved", { profileId: profile.id, path });
  console.log("\n✓ Session saved for profile", profile.id, "→", path);
  console.log("  Restart the booker, then Check login in the UI.\n");
}

async function main(): Promise<void> {
  migrateLegacyProfileData();
  const config = loadConfig();
  const profile = resolveProfileId(parseProfileArg());
  const profileDir = join(profile.dataDir, "pw-chrome-profile");

  console.log(`
========================================
 CourtReserve interactive login
 Profile: ${profile.name} (${profile.id})
========================================
1. Chrome will open to the club calendar.
2. Finish Cloudflare + login as THIS person.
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
      await saveSession(context, profile);
      rl.close();
      await context.close();
      return;
    }

    const loggedPage = await anyPageLoggedIn(context);
    if (loggedPage) {
      await saveSession(context, profile);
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
  recordCredentialsResult(
    false,
    "Interactive login timed out after 10 minutes",
    profile,
  );
  throw new Error(
    `Timed out. Re-run: npm run login -- --profile ${profile.id}`,
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
