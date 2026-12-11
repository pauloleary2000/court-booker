import { DateTime } from "luxon";
import type { AppConfig, RunSummary } from "./types.js";
import { runBookingPass } from "./book.js";
import { log } from "./logger.js";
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

function shouldRunForTarget(config: AppConfig): boolean {
  const target = targetBookingDate(config);
  const selections = loadSelections(config);
  return programsForDate(config, target).some((p) =>
    isProgramEnabled(selections, p.name),
  );
}

/**
 * Always-on loop: burst-poll around window open when the +10 day target
 * matches a configured weekday; otherwise idle-poll.
 */
export async function runScheduler(config: AppConfig): Promise<void> {
  log.info("Scheduler started", {
    timezone: config.timezone,
    windowOpenTime: config.windowOpenTime,
    bookingWindowDays: config.bookingWindowDays,
  });

  // Immediate pass on startup so deploy recovers missed windows
  if (shouldRunForTarget(config)) {
    log.info("Startup booking pass");
    await safePass(config);
  } else {
    log.info("Startup skip — no programs for target weekday", {
      target: targetBookingDate(config).toISODate(),
    });
  }

  for (;;) {
    const now = nowInTz(config.timezone);
    const burst = isInBurstWindow(config, now);
    const relevant = shouldRunForTarget(config);

    if (burst && relevant) {
      log.info("Burst window — running booking pass");
      await safePass(config);
      await sleep(config.burstIntervalSeconds * 1000);
      continue;
    }

    if (burst && !relevant) {
      log.info("Burst window but no programs for +10 day weekday — sleeping short");
      await sleep(config.burstIntervalSeconds * 1000);
      continue;
    }

    // Idle: sleep until next window open, but wake periodically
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

    // Near window open, or periodic check
    if (shouldRunForTarget(config) && (isInBurstWindow(config) || untilOpen <= idleMs)) {
      // If we're still far from open, only run once per idle cycle near open
      const minutesToOpen =
        (nextWindowOpen(config).toMillis() - DateTime.now().toMillis()) / 60000;
      if (minutesToOpen <= 1 || isInBurstWindow(config)) {
        await safePass(config);
      }
    }
  }
}

async function safePass(config: AppConfig): Promise<RunSummary | undefined> {
  try {
    const summary = await runBookingPass(config);
    log.info("Pass complete", {
      targetDate: summary.targetDate,
      results: summary.results,
      error: summary.error,
    });
    return summary;
  } catch (err) {
    log.error("Unhandled pass error", {
      error: err instanceof Error ? err.message : String(err),
    });
    return undefined;
  }
}
