import type { Page } from "playwright";
import type { DateTime } from "luxon";
import type { AppConfig, ProgramRule } from "./types.js";
import { log } from "./logger.js";
import {
  formatDateIso,
  minutesFromMidnight,
  parseDisplayTimeToMinutes,
  timesOverlap,
} from "./time.js";

export interface CalendarEventHit {
  title: string;
  startMinutes: number | null;
  endMinutes: number | null;
  locatorIndex: number;
  rawText: string;
  /** Absolute or relative href when discovered from list view */
  href?: string;
  source: "calendar" | "list";
}

async function goToDate(page: Page, config: AppConfig, date: DateTime): Promise<void> {
  const iso = formatDateIso(date);
  const us = date.toFormat("MM/dd/yyyy");

  // Prefer deep-link if CourtReserve accepts a date query
  const candidates = [
    `${config.calendarUrl}?date=${encodeURIComponent(us)}`,
    `${config.calendarUrl}?start=${iso}`,
    config.calendarUrl,
  ];

  await page.goto(candidates[0], { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);

  // Try date picker / goto date input common on CourtReserve calendars
  const dateInput = page
    .locator(
      'input.datepicker, input[name*="Date"], input#Date, .fc-datepicker input, input[type="date"]',
    )
    .first();

  if (await dateInput.isVisible().catch(() => false)) {
    await dateInput.click({ clickCount: 3 });
    await dateInput.fill(us);
    await dateInput.press("Enter");
    await page.waitForTimeout(1200);
  }

  // Mobile shell: "Select date" readonly textbox (Ant DatePicker)
  const mobileDate = page
    .locator(
      'input[placeholder="Select date"], input[aria-label*="date" i], .ant-picker input',
    )
    .first();
  if (await mobileDate.isVisible().catch(() => false)) {
    await mobileDate.click({ clickCount: 1 }).catch(() => undefined);
    await page.waitForTimeout(400);
    // Prefer typing US date then Enter; also try clicking day cell if panel opens
    await mobileDate.fill(us).catch(() => undefined);
    await mobileDate.press("Enter").catch(() => undefined);
    await page.waitForTimeout(800);
    const dayCell = page
      .locator(
        `.ant-picker-cell[title="${iso}"], td[title="${iso}"], [data-date="${iso}"]`,
      )
      .first();
    if (await dayCell.isVisible().catch(() => false)) {
      await dayCell.click().catch(() => undefined);
      await page.waitForTimeout(600);
    }
    log.info("Calendar navigated (mobile date)", { targetDate: iso });
    return;
  }

  // FullCalendar next/prev until title matches (desktop) — short timeout so refresh doesn't hang
  const toolbarTitle = page.locator(".fc-toolbar-title, .calendar-title").first();
  const hasToolbar = await toolbarTitle
    .waitFor({ state: "visible", timeout: 2500 })
    .then(() => true)
    .catch(() => false);

  if (hasToolbar) {
    const targetLabel = date.toFormat("MMMM d, yyyy");
    const shortLabel = date.toFormat("MMM d");

    for (let i = 0; i < 20; i++) {
      const titleText = ((await toolbarTitle.textContent().catch(() => "")) ?? "").trim();
      if (
        titleText.includes(targetLabel) ||
        titleText.includes(shortLabel) ||
        titleText.includes(date.toFormat("MMMM yyyy"))
      ) {
        const dayCell = page
          .locator(
            `.fc-daygrid-day[data-date="${iso}"], td[data-date="${iso}"], [data-date="${iso}"]`,
          )
          .first();
        if (await dayCell.isVisible().catch(() => false)) {
          await dayCell.click();
          await page.waitForTimeout(800);
        }
        break;
      }

      const next = page
        .locator(
          "button.fc-next-button, .fc-next-button, button:has-text(\">\"), a:has-text(\">\")",
        )
        .first();
      if (!(await next.isVisible().catch(() => false))) break;
      await next.click();
      await page.waitForTimeout(600);
    }
  }

  log.info("Calendar navigated", { targetDate: iso });
}

function extractTimes(text: string): { start: number | null; end: number | null } {
  // e.g. "5:00 PM - 7:00 PM", "7:00 p.m. - 9:00 p.m.", "17:00-19:00"
  const ampm = String.raw`(?:[ap]\.?m\.?)`;
  const range = text.match(
    new RegExp(
      String.raw`(\d{1,2}:\d{2}\s*${ampm}?)\s*[-–—to]+\s*(\d{1,2}:\d{2}\s*${ampm}?)`,
      "i",
    ),
  );
  if (range) {
    return {
      start: parseDisplayTimeToMinutes(range[1]),
      end: parseDisplayTimeToMinutes(range[2]),
    };
  }
  const single = text.match(
    new RegExp(String.raw`(\d{1,2}:\d{2}\s*${ampm})`, "i"),
  );
  if (single) {
    return { start: parseDisplayTimeToMinutes(single[1]), end: null };
  }
  return { start: null, end: null };
}

export async function collectDayEvents(
  page: Page,
  config: AppConfig,
  date: DateTime,
): Promise<CalendarEventHit[]> {
  await goToDate(page, config, date);

  const eventSelectors = [
    ".fc-event",
    ".fc-daygrid-event",
    ".fc-timegrid-event",
    ".calendar-event",
    "a.event",
    "[class*='event-title']",
    ".event-item",
  ].join(", ");

  const events = page.locator(eventSelectors);
  const count = await events.count();
  const hits: CalendarEventHit[] = [];

  for (let i = 0; i < count; i++) {
    const el = events.nth(i);
    const rawText = ((await el.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim();
    if (!rawText) continue;

    const title =
      (
        (await el.locator(".fc-event-title, .event-title, .title").first().textContent()) ??
        rawText
      )
        .replace(/\s+/g, " ")
        .trim();

    const { start, end } = extractTimes(rawText);
    hits.push({
      title,
      startMinutes: start,
      endMinutes: end,
      locatorIndex: i,
      rawText,
      source: "calendar",
    });
  }

  if (hits.length > 0) {
    log.info("Collected calendar events", { count: hits.length });
    return hits;
  }

  // Fallback: Events List page filtered by date text
  return collectFromEventsList(page, config, date);
}

async function collectFromEventsList(
  page: Page,
  config: AppConfig,
  date: DateTime,
): Promise<CalendarEventHit[]> {
  const listUrl =
    config.eventsListUrl ??
    `https://app.courtreserve.com/Online/Events/List/${config.orgId}`;
  await page.goto(listUrl, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(1500);

  const dateLabels = [
    date.toFormat("MMMM d, yyyy"),
    date.toFormat("MMM d, yyyy"),
    date.toFormat("M/d/yyyy"),
    date.toFormat("MM/dd/yyyy"),
    formatDateIso(date),
  ];

  const cards = page.locator(
    ".event-card, .event-item, .card, table tbody tr, .list-group-item, [class*='Event']",
  );
  const count = await cards.count();
  const hits: CalendarEventHit[] = [];

  for (let i = 0; i < count; i++) {
    const el = cards.nth(i);
    const rawText = ((await el.innerText().catch(() => "")) || "").replace(/\s+/g, " ").trim();
    if (!rawText || rawText.length > 800) continue;

    const onTargetDay = dateLabels.some((label) =>
      rawText.toLowerCase().includes(label.toLowerCase()),
    );
    // If list is already day-scoped, keep rows with times; else require date label
    if (!onTargetDay && !/\d{1,2}:\d{2}/.test(rawText)) continue;

    const link = el.locator("a[href*='Event'], a[href*='Events'], a").first();
    const href = (await link.getAttribute("href").catch(() => null)) ?? undefined;
    const title =
      ((await link.textContent().catch(() => null)) ?? rawText).replace(/\s+/g, " ").trim();
    const { start, end } = extractTimes(rawText);

    hits.push({
      title: title.slice(0, 160),
      startMinutes: start,
      endMinutes: end,
      locatorIndex: i,
      rawText,
      href: href ?? undefined,
      source: "list",
    });
  }

  log.info("Collected events via Events List fallback", { count: hits.length, listUrl });
  return hits;
}

export function matchEvents(
  hits: CalendarEventHit[],
  rule: ProgramRule,
): CalendarEventHit[] {
  const ruleStart = minutesFromMidnight(rule.startTime);
  const ruleEnd = minutesFromMidnight(rule.endTime);
  const nameNeedle = rule.name.toLowerCase();

  const matched = hits.filter((hit) => {
    const titleOk = hit.title.toLowerCase().includes(nameNeedle) ||
      hit.rawText.toLowerCase().includes(nameNeedle);
    if (!titleOk) return false;

    if (hit.startMinutes == null) {
      // Name match only if times unavailable in calendar text
      return true;
    }
    const end = hit.endMinutes ?? hit.startMinutes + (ruleEnd - ruleStart);
    return timesOverlap(hit.startMinutes, end, ruleStart, ruleEnd);
  });

  return rule.bookAllMatches ? matched : matched.slice(0, 1);
}

export async function openEventHit(
  page: Page,
  hit: CalendarEventHit,
): Promise<void> {
  if (hit.href) {
    const url = hit.href.startsWith("http")
      ? hit.href
      : new URL(hit.href, page.url()).toString();
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await page.waitForTimeout(1000);
    return;
  }

  const eventSelectors = [
    ".fc-event",
    ".fc-daygrid-event",
    ".fc-timegrid-event",
    ".calendar-event",
    "a.event",
    "[class*='event-title']",
    ".event-item",
    ".event-card",
    "table tbody tr",
    ".list-group-item",
    ".card",
  ].join(", ");

  await page.locator(eventSelectors).nth(hit.locatorIndex).click();
  await page.waitForLoadState("domcontentloaded");
  await page.waitForTimeout(1000);
}
