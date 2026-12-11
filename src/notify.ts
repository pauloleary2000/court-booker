import { log } from "./logger.js";
import type { RunSummary } from "./types.js";

export async function notifyRun(summary: RunSummary): Promise<void> {
  const url = process.env.NTFY_URL?.trim();
  if (!url) return;

  const who = summary.profileName || summary.profileId;
  const prefix = who ? `[${who}] ` : "";

  const booked = summary.results.filter((r) => r.outcome === "booked");
  const failed = summary.results.filter((r) =>
    ["error", "payment_required", "full"].includes(r.outcome),
  );

  let title: string;
  let body: string;
  let priority = "default";

  if (summary.error) {
    title = `${prefix}Court booker failed`;
    body = summary.error;
    priority = "high";
  } else if (booked.length > 0) {
    title = `${prefix}Booked ${booked.length} event(s) for ${summary.targetDate}`;
    body = booked.map((r) => `${r.title} → ${r.outcome}`).join("\n");
  } else if (failed.length > 0) {
    title = `${prefix}Booking issues for ${summary.targetDate}`;
    body = failed
      .map((r) => `${r.title}: ${r.outcome}${r.detail ? ` (${r.detail})` : ""}`)
      .join("\n");
    priority = "high";
  } else {
    title = `${prefix}No new bookings for ${summary.targetDate}`;
    body =
      summary.results.map((r) => `${r.title}: ${r.outcome}`).join("\n") ||
      "No matching events found";
  }

  try {
    const res = await fetch(url, {
      method: "POST",
      headers: {
        Title: title,
        Priority: priority,
      },
      body,
    });
    if (!res.ok) {
      log.warn("ntfy notify failed", { status: res.status });
    }
  } catch (err) {
    log.warn("ntfy notify error", {
      error: err instanceof Error ? err.message : String(err),
    });
  }
}
