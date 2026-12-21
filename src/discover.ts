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
import {
  formatDateIso,
  nowInTz,
  parseDisplayTimeToMinutes,
  weekdayName,
} from "./time.js";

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

function parseBookingDateIso(
  text: string,
  timezone: string,
): { dateIso: string; startTime: string; endTime: string } {
  // e.g. "Mon., Dec. 21st, 7:00 p.m. - 9:00 p.m." (year often omitted)
  const dateMatch = text.match(
    /(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:\.?,?\s+(\d{4}))?/i,
  );
  let dateIso = "";
  if (dateMatch) {
    const now = nowInTz(timezone);
    const year = dateMatch[3] ? Number(dateMatch[3]) : now.year;
    const raw = `${dateMatch[1]} ${dateMatch[2]} ${year}`;
    let parsed = DateTime.fromFormat(raw, "MMM d yyyy", { zone: timezone });
    // If month/day already passed this year and no explicit year, roll to next year
    if (parsed.isValid && !dateMatch[3] && parsed < now.startOf("day")) {
      parsed = parsed.plus({ years: 1 });
    }
    if (parsed.isValid) dateIso = formatDateIso(parsed);
  }

  const timeRange = text.match(
    /(\d{1,2}:\d{2}\s*[ap]\.?m\.?)\s*[-–—]\s*(\d{1,2}:\d{2}\s*[ap]\.?m\.?)/i,
  );
  const startMins = timeRange
    ? parseDisplayTimeToMinutes(timeRange[1])
    : null;
  const endMins = timeRange ? parseDisplayTimeToMinutes(timeRange[2]) : null;
  const toHhmm = (mins: number | null) => {
    if (mins == null) return "";
    return `${String(Math.floor(mins / 60)).padStart(2, "0")}:${String(mins % 60).padStart(2, "0")}`;
  };

  return {
    dateIso,
    startTime: toHhmm(startMins),
    endTime: toHhmm(endMins),
  };
}

async function scrapeMyBookings(
  page: import("playwright").Page,
  config: AppConfig,
): Promise<DashboardEvent[]> {
  // Mobile member shell: Account → My Bookings
  const url = `https://app.courtreserve.com/Online/Bookings/List/${config.orgId}`;
  const booked: DashboardEvent[] = [];

  try {
    await page.goto(url, { waitUntil: "domcontentloaded", timeout: 30000 });
    await page.waitForTimeout(1500);

    // Ensure Active tab
    const activeTab = page.locator('text=Active').first();
    if (await activeTab.isVisible().catch(() => false)) {
      await activeTab.click().catch(() => undefined);
      await page.waitForTimeout(500);
    }

    const body = ((await page.locator("body").innerText().catch(() => "")) || "")
      .replace(/\r/g, "");
    if (!/my bookings/i.test(body)) {
      log.warn("My Bookings page unexpected content", {
        url,
        snippet: body.slice(0, 200),
      });
      return booked;
    }

    // Split on Edit actions that terminate each card
    const chunks = body.split(
      /(?:Edit Registration|Edit Waitlist|Edit Reservation)\s*/i,
    );
    for (const [i, chunk] of chunks.entries()) {
      const text = chunk.replace(/\s+/g, " ").trim();
      if (!text || text.length < 10) continue;

      const matchedProgram = config.programs.find((p) =>
        text.toLowerCase().includes(p.name.toLowerCase()),
      );
      if (!matchedProgram) continue;

      const waitlisted = /waitlisted/i.test(text);
      const { dateIso, startTime, endTime } = parseBookingDateIso(
        text,
        config.timezone,
      );
      const start = startTime || matchedProgram.startTime;
      const id = eventKey(dateIso || `booking-${i}`, matchedProgram.name, start);

      booked.push({
        id,
        program: matchedProgram.name,
        title: matchedProgram.name,
        date: dateIso,
        weekday: dateIso
          ? weekdayName(DateTime.fromISO(dateIso, { zone: config.timezone }))
          : "",
        startTime: start,
        endTime: endTime || matchedProgram.endTime,
        status: waitlisted ? "waitlisted" : "booked",
        detail: waitlisted ? "Waitlisted" : "Active registration",
        selected: true,
      });
    }

    log.info("My Bookings scrape", {
      url,
      count: booked.length,
      items: booked.map((b) => `${b.date} ${b.program} ${b.status}`),
    });
  } catch (err) {
    log.warn("My Bookings scrape failed", {
      url,
      error: err instanceof Error ? err.message : String(err),
    });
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

    // My Bookings first (authoritative for registered/waitlisted) — before slow calendar days
    const booked = await scrapeMyBookings(page, config);
    for (const b of booked) {
      for (const [id, ev] of byId) {
        if (
          ev.program === b.program &&
          ev.date &&
          b.date &&
          ev.date === b.date
        ) {
          ev.status = b.status === "waitlisted" ? "waitlisted" : "booked";
          ev.detail = b.detail ?? ev.detail;
          byId.set(id, ev);
        }
      }
      if (
        b.date &&
        ![...byId.values()].some(
          (ev) => ev.program === b.program && ev.date === b.date,
        )
      ) {
        byId.set(b.id, { ...b, selected: true });
      }
    }

    // Persist early so the UI can show booked/waitlisted even if calendar days hang
    saveCache(
      {
        refreshedAt: new Date().toISOString(),
        events: [...byId.values()].sort((a, b) =>
          a.date === b.date
            ? a.startTime.localeCompare(b.startTime)
            : a.date.localeCompare(b.date),
        ),
        booked,
        lastRun: loadCache(profile).lastRun ?? null,
        refreshError: undefined,
      },
      profile,
    );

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
              if (ev.status !== "booked" && ev.status !== "waitlisted") {
                ev.status = "opens_later";
                ev.detail = "Not listed yet on calendar";
              }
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
            const prior = byId.get(id) ?? existing;
            const status: DashboardEvent["status"] =
              prior?.status === "booked" || prior?.status === "waitlisted"
                ? prior.status
                : "available";

            const event: DashboardEvent = {
              id,
              program: rule.name,
              title: hit.title || rule.name,
              date: dateIso,
              weekday: weekdayName(date),
              startTime: start,
              endTime: end,
              status,
              detail:
                status === "booked" || status === "waitlisted"
                  ? prior?.detail
                  : hit.rawText.slice(0, 160),
              selected,
            };

            if (matched.length === 1 && existing) {
              byId.set(existing.id, {
                ...existing,
                ...event,
                id: existing.id,
                status:
                  existing.status === "booked" ||
                  existing.status === "waitlisted"
                    ? existing.status
                    : event.status,
              });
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
