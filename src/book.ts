import { join } from "node:path";
import type { Page } from "playwright";
import type { DateTime } from "luxon";
import type { AppConfig, BookingResult, RunSummary } from "./types.js";
import {
  collectDayEvents,
  matchEvents,
  openEventHit,
} from "./calendar.js";
import { getDataDir, log } from "./logger.js";
import {
  ensureLoggedIn,
  openSession,
  saveStorageState,
} from "./login.js";
import { notifyRun } from "./notify.js";
import {
  getProfileCredentials,
  type ProfileContext,
} from "./profiles.js";
import {
  eventKey,
  isProgramEnabled,
  loadSelections,
  shouldBookOccurrence,
} from "./selections.js";
import { saveLastRun } from "./store.js";
import { formatDateIso, programsForDate, targetBookingDate } from "./time.js";

function minsToHhmm(mins: number | null, fallback: string): string {
  if (mins == null || Number.isNaN(mins)) return fallback;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

async function screenshot(page: Page, name: string): Promise<string> {
  const path = join(getDataDir(), `screenshot-${name}-${Date.now()}.png`);
  await page.screenshot({ path, fullPage: true });
  return path;
}

async function pageSays(page: Page, patterns: RegExp[]): Promise<boolean> {
  const text = ((await page.locator("body").innerText().catch(() => "")) || "").toLowerCase();
  return patterns.some((p) => p.test(text));
}

async function clickFirstVisible(
  page: Page,
  selectors: string[],
): Promise<boolean> {
  for (const sel of selectors) {
    const loc = page.locator(sel).first();
    if (await loc.isVisible().catch(() => false)) {
      await loc.click();
      await page.waitForTimeout(800);
      return true;
    }
  }
  return false;
}

async function looksAlreadyRegistered(page: Page): Promise<boolean> {
  const withdraw = await page
    .locator('button:has-text("Withdraw"), a:has-text("Withdraw")')
    .first()
    .isVisible()
    .catch(() => false);
  if (withdraw) return true;

  const registerVisible = await page
    .locator('button:has-text("Register"), a:has-text("Register")')
    .first()
    .isVisible()
    .catch(() => false);
  if (registerVisible) return false;

  return pageSays(page, [
    /my registration\(s\)/i,
    /already registered/i,
    /you are already/i,
  ]);
}

/**
 * CourtReserve SignUp often requires agreeing to Required Disclosure(s) before Finalize.
 * Do NOT flip "Additional Dates" toggles — only the disclosure agree control.
 */
async function agreeRequiredDisclosures(page: Page): Promise<void> {
  // Prefer the explicit disclosure agree control
  const agreeLabel = page
    .locator(
      'text=Check to agree to above disclosure, text=/agree to (above|the) disclosure/i, label:has-text("agree to")',
    )
    .first();
  if (await agreeLabel.isVisible().catch(() => false)) {
    // Click nearby unchecked switch if present, else the label
    const row = agreeLabel.locator(
      'xpath=ancestor::*[.//*[@role="switch"] or .//*[contains(@class,"ant-switch")]][1]',
    );
    const sw = row
      .locator('button[role="switch"], [role="switch"], .ant-switch')
      .first();
    if (await sw.isVisible().catch(() => false)) {
      const checked =
        (await sw.getAttribute("aria-checked").catch(() => null)) === "true";
      if (!checked) {
        await sw.click();
        await page.waitForTimeout(300);
      }
      return;
    }
    await agreeLabel.click();
    await page.waitForTimeout(300);
    return;
  }

  // Fallback: only switches inside a Required Disclosure(s) section
  const disclosureSection = page
    .locator(
      'section:has-text("Required Disclosure"), div:has-text("Required Disclosure"):has([role="switch"])',
    )
    .last();
  const switches = disclosureSection.locator(
    'button[role="switch"], [role="switch"], .ant-switch',
  );
  const count = await switches.count().catch(() => 0);
  for (let i = 0; i < count; i++) {
    const sw = switches.nth(i);
    if (!(await sw.isVisible().catch(() => false))) continue;
    if ((await sw.getAttribute("aria-disabled").catch(() => null)) === "true") {
      continue;
    }
    const checked =
      (await sw.getAttribute("aria-checked").catch(() => null)) === "true" ||
      (await sw
        .evaluate((el) => el.classList.contains("ant-switch-checked"))
        .catch(() => false));
    if (!checked) {
      await sw.click();
      await page.waitForTimeout(300);
    }
  }
}

async function registerForOpenEvent(
  page: Page,
  config: AppConfig,
  programName: string,
  dateIso: string,
  title: string,
): Promise<BookingResult> {
  const base: Omit<BookingResult, "outcome" | "detail"> = {
    program: programName,
    date: dateIso,
    title,
  };

  try {
    if (await looksAlreadyRegistered(page)) {
      return { ...base, outcome: "already_registered" };
    }

    const registerClicked = await clickFirstVisible(page, [
      'button:has-text("Register")',
      'a:has-text("Register")',
      'input[value="Register"]',
      'button:has-text("Sign Up")',
      'a:has-text("Sign Up")',
    ]);

    let waitlistFlow = false;
    if (!registerClicked) {
      const waitlistCta = await page
        .locator(
          'button:has-text("Join Waitlist"), a:has-text("Join Waitlist"), button:has-text("Waitlist"), a:has-text("Waitlist")',
        )
        .first()
        .isVisible()
        .catch(() => false);

      if (waitlistCta || (await pageSays(page, [/waitlist/i, /full/i]))) {
        if (!config.joinWaitlist) {
          return { ...base, outcome: "full", detail: "waitlist available but disabled" };
        }
        if (!waitlistCta) {
          return { ...base, outcome: "full" };
        }
        waitlistFlow = true;
        await clickFirstVisible(page, [
          'button:has-text("Join Waitlist")',
          'a:has-text("Join Waitlist")',
          'button:has-text("Waitlist")',
          'a:has-text("Waitlist")',
        ]);
      } else if (await pageSays(page, [/full/i, /no spots/i, /sold out/i])) {
        return { ...base, outcome: "full" };
      } else if (await looksAlreadyRegistered(page)) {
        return { ...base, outcome: "already_registered" };
      } else {
        const shot = await screenshot(page, "no-register");
        return {
          ...base,
          outcome: "error",
          detail: `No Register control found (${shot})`,
        };
      }
    }

    if (waitlistFlow) {
      // Confirm page: /Online/Events/SignUpToWaitingList/... — no disclosure/Finalize
      await page
        .waitForURL(/SignUpToWaitingList/i, { timeout: 8000 })
        .catch(() => undefined);
      await page
        .locator('button:has-text("Join Waitlist")')
        .first()
        .waitFor({ state: "visible", timeout: 8000 })
        .catch(() => undefined);

      const confirmed = await clickFirstVisible(page, [
        'button:has-text("Join Waitlist")',
        'a:has-text("Join Waitlist")',
      ]);
      await page.waitForTimeout(1500);
      await page
        .waitForURL(/Events\/Details/i, { timeout: 10000 })
        .catch(() => undefined);

      if (
        (await page
          .locator('button:has-text("Unsubscribe")')
          .first()
          .isVisible()
          .catch(() => false)) ||
        (await pageSays(page, [/#\d+\s+on waitlist/i, /waitlisted on/i]))
      ) {
        return {
          ...base,
          outcome: "waitlisted",
          detail: confirmed
            ? "Joined via SignUpToWaitingList confirm"
            : "Waitlist confirm UI incomplete",
        };
      }

      const shot = await screenshot(page, "waitlist-uncertain");
      return {
        ...base,
        outcome: "error",
        detail: `Uncertain waitlist state (${shot})`,
      };
    }

    // Open-spot path: /Online/Events/SignUpToEvent/{orgId}?eventId=...&reservationId=...
    await page
      .waitForURL(/SignUpToEvent|Checkout|Payment/i, { timeout: 8000 })
      .catch(() => undefined);
    await page
      .locator('button:has-text("Finalize Registration"), button:has-text("Finalize")')
      .first()
      .waitFor({ state: "visible", timeout: 8000 })
      .catch(() => undefined);

    await agreeRequiredDisclosures(page);

    const finalized = await clickFirstVisible(page, [
      'button:has-text("Finalize Registration")',
      'button:has-text("Finalize")',
      'button:has-text("Confirm")',
      'button:has-text("Submit")',
      'input[value*="Finalize"]',
      'button:has-text("Complete Registration")',
    ]);

    if (!finalized) {
      await page.waitForTimeout(800);
    } else {
      await page.waitForTimeout(1500);
      await page
        .waitForURL(/Events\/Details|Checkout|Payment|Receipt|Confirmation/i, {
          timeout: 10000,
        })
        .catch(() => undefined);
    }

    // Payment / checkout (FREE events skip this)
    const onCheckout =
      page.url().toLowerCase().includes("checkout") ||
      (await pageSays(page, [/payment information/i, /order details/i, /pay now/i]));

    if (onCheckout) {
      if (!config.attemptPayment) {
        return {
          ...base,
          outcome: "payment_required",
          detail: "Checkout reached; attemptPayment=false",
        };
      }

      const paid = await clickFirstVisible(page, [
        'button:has-text("Pay")',
        'button:has-text("Pay Now")',
        'input[value="Pay"]',
        'button:has-text("Submit Payment")',
      ]);

      if (!paid) {
        const shot = await screenshot(page, "payment");
        return {
          ...base,
          outcome: "payment_required",
          detail: `Could not complete payment (${shot})`,
        };
      }
      await page.waitForTimeout(2000);
    }

    if (
      await pageSays(page, [
        /registration complete/i,
        /successfully registered/i,
        /thank you/i,
        /you are registered/i,
        /receipt/i,
      ])
    ) {
      return { ...base, outcome: "booked" };
    }

    // Success lands back on Details with Edit + Withdraw (no separate receipt for FREE)
    if (await looksAlreadyRegistered(page)) {
      return { ...base, outcome: "booked", detail: "Withdraw/Edit visible after finalize" };
    }

    if (await pageSays(page, [/already registered/i, /you are already/i])) {
      return { ...base, outcome: "already_registered" };
    }

    if (await pageSays(page, [/waitlist/i])) {
      return { ...base, outcome: "waitlisted" };
    }

    const registerStillThere = await page
      .locator('button:has-text("Register"), a:has-text("Register")')
      .first()
      .isVisible()
      .catch(() => false);
    if (!registerStillThere && !onCheckout) {
      return {
        ...base,
        outcome: "booked",
        detail: "Register control gone; assumed success",
      };
    }

    const shot = await screenshot(page, "uncertain");
    return {
      ...base,
      outcome: "error",
      detail: `Uncertain registration state (${shot})`,
    };
  } catch (err) {
    const shot = await screenshot(page, "exception").catch(() => "");
    return {
      ...base,
      outcome: "error",
      detail: `${err instanceof Error ? err.message : String(err)}${shot ? ` (${shot})` : ""}`,
    };
  }
}

async function bookMatchingPrograms(
  page: Page,
  config: AppConfig,
  profile: ProfileContext,
  targetDate: DateTime,
): Promise<BookingResult[]> {
  const dateIso = formatDateIso(targetDate);
  const rules = programsForDate(config, targetDate);
  if (rules.length === 0) {
    log.info("No configured programs for target weekday", {
      profileId: profile.id,
      date: dateIso,
      weekday: targetDate.toFormat("cccc"),
    });
    return [];
  }

  const hits = await collectDayEvents(page, config, targetDate);
  const results: BookingResult[] = [];
  const selections = loadSelections(config, profile);

  for (const rule of rules) {
    if (!isProgramEnabled(selections, rule.name)) {
      results.push({
        program: rule.name,
        date: dateIso,
        title: rule.name,
        outcome: "skipped",
        detail: "Program disabled in web UI",
      });
      continue;
    }

    const matched = matchEvents(hits, rule);
    if (matched.length === 0) {
      results.push({
        program: rule.name,
        date: dateIso,
        title: rule.name,
        outcome: "not_found",
        detail: "No calendar event matched name/time",
      });
      continue;
    }

    // Re-collect indices after each navigation by matching title again from a fresh calendar view
    for (const [idx, hit] of matched.entries()) {
      const start = minsToHhmm(hit.startMinutes, rule.startTime);
      const occurrenceIds = [
        matched.length > 1
          ? eventKey(dateIso, rule.name, `${start}#${idx}`)
          : eventKey(dateIso, rule.name, start),
        eventKey(dateIso, rule.name, rule.startTime),
        eventKey(dateIso, rule.name, start),
      ];
      const allowed = occurrenceIds.some((id) => {
        if (Object.prototype.hasOwnProperty.call(selections.events, id)) {
          return selections.events[id] === true;
        }
        return shouldBookOccurrence(selections, rule.name, dateIso, rule.startTime);
      });
      if (!allowed) {
        results.push({
          program: rule.name,
          date: dateIso,
          title: hit.title,
          outcome: "skipped",
          detail: "Session unchecked in web UI",
        });
        continue;
      }

      log.info("Attempting registration", {
        profileId: profile.id,
        program: rule.name,
        title: hit.title,
        date: dateIso,
      });

      // Return to calendar each time so indices stay valid
      const freshHits = await collectDayEvents(page, config, targetDate);
      const again = matchEvents(freshHits, rule).find(
        (h) =>
          h.title === hit.title ||
          h.rawText === hit.rawText ||
          (h.startMinutes === hit.startMinutes &&
            h.title.toLowerCase().includes(rule.name.toLowerCase())),
      );

      if (!again) {
        results.push({
          program: rule.name,
          date: dateIso,
          title: hit.title,
          outcome: "not_found",
          detail: "Event disappeared on refresh",
        });
        continue;
      }

      await openEventHit(page, again);
      const result = await registerForOpenEvent(
        page,
        config,
        rule.name,
        dateIso,
        again.title,
      );
      results.push(result);
      log.info("Registration result", result);
    }
  }

  return results;
}

export async function runBookingPass(
  config: AppConfig,
  profile: ProfileContext,
): Promise<RunSummary> {
  const startedAt = new Date().toISOString();
  const targetDate = targetBookingDate(config);
  const targetIso = formatDateIso(targetDate);

  const summary: RunSummary = {
    startedAt,
    targetDate: targetIso,
    results: [],
    profileId: profile.id,
    profileName: profile.name,
  };

  let session: Awaited<ReturnType<typeof openSession>> | null = null;
  try {
    const credentials = getProfileCredentials(profile);
    session = await openSession(profile);
    const page = session.context.pages()[0] ?? (await session.context.newPage());

    await ensureLoggedIn(page, config, credentials);
    await saveStorageState(session.context, profile);

    summary.results = (
      await bookMatchingPrograms(page, config, profile, targetDate)
    ).map((r) => ({ ...r, profileId: profile.id }));

    await saveStorageState(session.context, profile);
  } catch (err) {
    summary.error = err instanceof Error ? err.message : String(err);
    log.error("Booking pass failed", {
      profileId: profile.id,
      error: summary.error,
    });
  } finally {
    if (session) await session.close();
  }

  saveLastRun(summary, profile);
  await notifyRun(summary);
  return summary;
}
