import { DateTime } from "luxon";
import type { AppConfig } from "./types.js";
import { collectDayEvents, matchEvents } from "./calendar.js";
import { recordCredentialsResult } from "./credentials.js";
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
import { eventKey, loadSelections } from "./selections.js";
import {
  type DashboardCache,
  type DashboardEvent,
  loadCache,
  loadLastRun,
  saveCache,
} from "./store.js";
import { formatDateIso, nowInTz, weekdayName } from "./time.js";

function minutesToHhmm(mins: number | null, fallback: string): string {
  if (mins == null || Number.isNaN(mins)) return fallback;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}`;
}

/** Build expected slots from program rules for today .. today+window */
export function buildExpectedEvents(
  config: AppConfig,
  profile: ProfileContext,
): DashboardEvent[] {
  const selections = loadSelections(config, profile);
  const now = nowInTz(config.timezone).startOf("day");
  const events: DashboardEvent[] = [];

  for (let offset = 0; offset <= config.bookingWindowDays; offset++) {
    const date = now.plus({ days: offset });
    const day = weekdayName(date);
    const dateIso = formatDateIso(date);

    for (const rule of config.programs) {
      if (!rule.weekdays.includes(day)) continue;
      const id = eventKey(dateIso, rule.name, rule.startTime);
      const selected =
        selections.events[id] ?? selections.programs[rule.name] !== false;

      let status: DashboardEvent["status"] = "opens_later";
      let detail: string | undefined;
      if (offset < config.bookingWindowDays) {
        status = "unknown";
        detail = "Within window — refresh to check CourtReserve";
      } else {
        const [h, m] = config.windowOpenTime.split(":").map(Number);
        const opensAt = date
          .minus({ days: config.bookingWindowDays })
          .set({ hour: h, minute: m, second: 0, millisecond: 0 });
        const nowFull = nowInTz(config.timezone);
        if (nowFull >= opensAt) {
          status = "available";
          detail = "Window should be open";
        } else {
          status = "opens_later";
          detail = `Opens ${opensAt.toFormat("ccc LLL d t")}`;
        }
      }

      events.push({
        id,
        program: rule.name,
        title: rule.name,
        date: dateIso,
        weekday: day,
        startTime: rule.startTime,
        endTime: rule.endTime,
        status,
        detail,
        selected,
      });
    }
  }

  return events;
}

async function scrapeMyBookings(
  page: import("playwright").Page,
  config: AppConfig,
): Promise<DashboardEvent[]> {
  const candidates = [
    `https://app.courtreserve.com/Online/Members/Bookings/${config.orgId}`,
    `https://app.courtreserve.com/Online/MyAccount/MyBookings/${config.orgId}`,
    `https://app.courtreserve.com/Online/MyReservations/${config.orgId}`,
    `https://app.courtreserve.com/Online/Calendar/Events/${config.orgId}`,
  ];

  const booked: DashboardEvent[] = [];
  const programNames = config.programs.map((p) => p.name.toLowerCase());

  for (const url of candidates.slice(0, 3)) {
    try {
      await page.goto(url, { waitUntil: "domcontentloaded", timeout: 20000 });
      await page.waitForTimeout(1200);
      const body = ((await page.locator("body").innerText()) || "").replace(
        /\s+/g,
        " ",
      );
      if (/page not found|404|error/i.test(body) && body.length < 500) continue;

      const myBookings = page
        .locator('a:has-text("My Bookings"), a:has-text("My Reservations")')
        .first();
      if (await myBookings.isVisible().catch(() => false)) {
        await myBookings.click();
        await page.waitForLoadState("domcontentloaded");
        await page.waitForTimeout(1000);
      }

      const rows = page.locator(
        "table tbody tr, .booking-item, .reservation-item, .card, .list-group-item",
      );
      const count = await rows.count();
      for (let i = 0; i < Math.min(count, 80); i++) {
        const text = ((await rows.nth(i).innerText().catch(() => "")) || "")
          .replace(/\s+/g, " ")
          .trim();
        if (!text) continue;
        const matchedProgram = config.programs.find((p) =>
          text.toLowerCase().includes(p.name.toLowerCase()),
        );
        if (
          !matchedProgram &&
          !programNames.some((n) => text.toLowerCase().includes(n))
        ) {
          continue;
        }
        const program = matchedProgram?.name ?? "Unknown";
        const dateMatch = text.match(
          /(\d{1,2}\/\d{1,2}\/\d{2,4})|(\d{4}-\d{2}-\d{2})|(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\s+\d{1,2},?\s+\d{4}/i,
        );
        let dateIso = "";
        if (dateMatch) {
          const parsed = DateTime.fromFormat(dateMatch[0], "M/d/yyyy", {
            zone: config.timezone,
          }).isValid
            ? DateTime.fromFormat(dateMatch[0], "M/d/yyyy", {
                zone: config.timezone,
              })
            : DateTime.fromJSDate(new Date(dateMatch[0]), {
                zone: config.timezone,
              });
          dateIso = parsed.isValid ? formatDateIso(parsed) : dateMatch[0];
        }
        const id = eventKey(
          dateIso || `row-${i}`,
          program,
          matchedProgram?.startTime ?? "",
        );
        booked.push({
          id,
          program,
          title: text.slice(0, 120),
          date: dateIso,
          weekday: dateIso
            ? weekdayName(DateTime.fromISO(dateIso, { zone: config.timezone }))
            : "",
          startTime: matchedProgram?.startTime ?? "",
          endTime: matchedProgram?.endTime ?? "",
          status: "booked",
          selected: true,
        });
      }
      if (booked.length > 0) break;
    } catch (err) {
      log.warn("My Bookings scrape attempt failed", {
        url,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  return booked;
}

export async function refreshDashboard(
  config: AppConfig,
  profile: ProfileContext,
): Promise<DashboardCache> {
  const selections = loadSelections(config, profile);
  const expected = buildExpectedEvents(config, profile);
  const byId = new Map(expected.map((e) => [e.id, e]));

  let refreshError: string | undefined;
  const session = await openSession(profile);

  try {
    const credentials = getProfileCredentials(profile);
    const page = session.context.pages()[0] ?? (await session.context.newPage());
    await ensureLoggedIn(page, config, credentials);
    await saveStorageState(session.context, profile);
    recordCredentialsResult(true, "Login succeeded during refresh", profile);

    const now = nowInTz(config.timezone).startOf("day");

    for (let offset = 0; offset <= config.bookingWindowDays; offset++) {
      const date = now.plus({ days: offset });
      const rules = config.programs.filter((p) =>
        p.weekdays.includes(weekdayName(date)),
      );
      if (rules.length === 0) continue;

      try {
        const hits = await collectDayEvents(page, config, date);
        const dateIso = formatDateIso(date);

        for (const rule of rules) {
          const matched = matchEvents(hits, rule);
          if (matched.length === 0) {
            const id = eventKey(dateIso, rule.name, rule.startTime);
            const ev = byId.get(id);
            if (ev && offset === config.bookingWindowDays) {
              ev.status = "opens_later";
              ev.detail = "Not listed yet on calendar";
            }
            continue;
          }

          matched.forEach((hit, idx) => {
            const start = minutesToHhmm(hit.startMinutes, rule.startTime);
            const end = minutesToHhmm(hit.endMinutes, rule.endTime);
            const id =
              matched.length > 1
                ? eventKey(dateIso, rule.name, `${start}#${idx}`)
                : eventKey(dateIso, rule.name, start);

            const selected =
              selections.events[id] ??
              selections.events[eventKey(dateIso, rule.name, rule.startTime)] ??
              selections.programs[rule.name] !== false;

            const existing = byId.get(
              eventKey(dateIso, rule.name, rule.startTime),
            );
            const status: DashboardEvent["status"] = "available";

            const event: DashboardEvent = {
              id,
              program: rule.name,
              title: hit.title || rule.name,
              date: dateIso,
              weekday: weekdayName(date),
              startTime: start,
              endTime: end,
              status,
              detail: hit.rawText.slice(0, 160),
              selected,
            };

            if (matched.length === 1 && existing) {
              byId.set(existing.id, { ...existing, ...event, id: existing.id });
            } else {
              byId.set(id, event);
              if (existing && matched.length > 1) byId.delete(existing.id);
            }
          });
        }
      } catch (err) {
        log.warn("Day scrape failed", {
          date: formatDateIso(date),
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    const booked = await scrapeMyBookings(page, config);
    for (const b of booked) {
      for (const [id, ev] of byId) {
        if (
          ev.program === b.program &&
          ev.date &&
          b.date &&
          ev.date === b.date
        ) {
          ev.status = "booked";
          byId.set(id, ev);
        }
      }
    }

    await saveStorageState(session.context, profile);

    const cache: DashboardCache = {
      refreshedAt: new Date().toISOString(),
      events: [...byId.values()].sort((a, b) =>
        a.date === b.date
          ? a.startTime.localeCompare(b.startTime)
          : a.date.localeCompare(b.date),
      ),
      booked,
      lastRun: loadCache(profile).lastRun ?? null,
      refreshError,
    };
    saveCache(cache, profile);
    return cache;
  } catch (err) {
    refreshError = err instanceof Error ? err.message : String(err);
    log.error("Dashboard refresh failed", {
      profileId: profile.id,
      error: refreshError,
    });
    if (/login failed|credentials|password|still on login/i.test(refreshError)) {
      recordCredentialsResult(false, refreshError, profile);
    }
    const cache: DashboardCache = {
      ...loadCache(profile),
      events: [...byId.values()],
      refreshedAt: new Date().toISOString(),
      refreshError,
    };
    saveCache(cache, profile);
    return cache;
  } finally {
    await session.close();
  }
}

export function getDashboard(
  config: AppConfig,
  profile: ProfileContext,
): DashboardCache {
  const cache = loadCache(profile);
  if (cache.events.length === 0) {
    cache.events = buildExpectedEvents(config, profile);
  } else {
    const selections = loadSelections(config, profile);
    for (const ev of cache.events) {
      ev.selected =
        selections.events[ev.id] ?? selections.programs[ev.program] !== false;
    }
  }
  cache.lastRun = cache.lastRun ?? loadLastRun(profile);
  return cache;
}
