import { DateTime } from "luxon";
import type { AppConfig, RunSummary } from "./types.js";
import { runBookingPass } from "./book.js";
import { log } from "./logger.js";
import { enabledProfiles, type ProfileContext } from "./profiles.js";
import { isProgramEnabled, loadSelections } from "./selections.js";
import {
  isInBurstWindow,
  nextWindowOpen,
  nowInTz,
  programsForDate,
  targetBookingDate,
} from "./time.js";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function shouldRunForProfile(
  config: AppConfig,
  profile: ProfileContext,
): boolean {
  const target = targetBookingDate(config);
  const selections = loadSelections(config, profile);
  return programsForDate(config, target).some((p) =>
    isProgramEnabled(selections, p.name),
  );
}

function anyProfileShouldRun(config: AppConfig): boolean {
  return enabledProfiles().some((p) => shouldRunForProfile(config, p));
}

/**
 * Always-on loop: burst-poll around window open when the +10 day target
 * matches a configured weekday; otherwise idle-poll.
 * Runs each enabled profile sequentially.
 */
export async function runScheduler(config: AppConfig): Promise<void> {
  log.info("Scheduler started", {
    timezone: config.timezone,
    windowOpenTime: config.windowOpenTime,
    bookingWindowDays: config.bookingWindowDays,
    profiles: enabledProfiles().map((p) => p.id),
  });

  if (process.env.SKIP_STARTUP_BOOKING === "true") {
    log.info("Startup booking skipped (SKIP_STARTUP_BOOKING=true)");
  } else if (anyProfileShouldRun(config)) {
    log.info("Startup booking passes");
    await safePasses(config);
  } else {
    log.info("Startup skip — no programs for target weekday", {
      target: targetBookingDate(config).toISODate(),
    });
  }

  for (;;) {
    const now = nowInTz(config.timezone);
    const burst = isInBurstWindow(config, now);
    const relevant = anyProfileShouldRun(config);

    if (burst && relevant) {
      log.info("Burst window — running booking passes");
      await safePasses(config);
      await sleep(config.burstIntervalSeconds * 1000);
      continue;
    }

    if (burst && !relevant) {
      log.info(
        "Burst window but no programs for +10 day weekday — sleeping short",
      );
      await sleep(config.burstIntervalSeconds * 1000);
      continue;
    }

    const nextOpen = nextWindowOpen(config, now);
    const idleMs = config.idleIntervalMinutes * 60 * 1000;
    const untilOpen = nextOpen.toMillis() - DateTime.now().toMillis();
    const waitMs = Math.min(idleMs, Math.max(5_000, untilOpen));

    log.info("Idle sleep", {
      waitMinutes: Math.round(waitMs / 60000),
      nextWindowOpen: nextOpen.toISO(),
      targetDate: targetBookingDate(config).toISODate(),
    });

    await sleep(waitMs);

    if (
      anyProfileShouldRun(config) &&
      (isInBurstWindow(config) || untilOpen <= idleMs)
    ) {
      const minutesToOpen =
        (nextWindowOpen(config).toMillis() - DateTime.now().toMillis()) / 60000;
      if (minutesToOpen <= 1 || isInBurstWindow(config)) {
        await safePasses(config);
      }
    }
  }
}

async function safePasses(config: AppConfig): Promise<RunSummary[]> {
  const summaries: RunSummary[] = [];
  for (const profile of enabledProfiles()) {
    if (!shouldRunForProfile(config, profile)) {
      log.info("Skip profile — no enabled programs for target", {
        profileId: profile.id,
        target: targetBookingDate(config).toISODate(),
      });
      continue;
    }
    const summary = await safePass(config, profile);
    if (summary) summaries.push(summary);
  }
  return summaries;
}

async function safePass(
  config: AppConfig,
  profile: ProfileContext,
): Promise<RunSummary | undefined> {
  try {
    const summary = await runBookingPass(config, profile);
    log.info("Pass complete", {
      profileId: profile.id,
      targetDate: summary.targetDate,
      results: summary.results,
      error: summary.error,
    });
    return summary;
  } catch (err) {
    log.error("Unhandled pass error", {
      profileId: profile.id,
      error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}
