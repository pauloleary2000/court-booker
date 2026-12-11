import { config as loadEnv } from "dotenv";
import { loadConfig } from "./config.js";
import { loadCredentialsStatus, verifyCredentials } from "./credentials.js";
import { log } from "./logger.js";
import { runBookingPass } from "./book.js";
import { runScheduler } from "./scheduler.js";
import { startServer } from "./server.js";

loadEnv();

async function main(): Promise<void> {
  const once = process.argv.includes("--once");
  const config = loadConfig();

  log.info("Court Reserve Event Auto-Booker", {
    orgId: config.orgId,
    programs: config.programs.map((p) => p.name),
    mode: once ? "once" : "scheduler+ui",
  });

  if (once) {
    const summary = await runBookingPass(config);
    if (summary.error) {
      process.exitCode = 1;
    }
    return;
  }

  startServer(config);

  // Background credential probe on boot (don't block scheduler)
  const existing = loadCredentialsStatus();
  if (existing.level !== "green") {
    void verifyCredentials(config).catch((err) => {
      log.warn("Startup credential check error", {
        error: err instanceof Error ? err.message : String(err),
      });
    });
  }

  await runScheduler(config);
}

main().catch((err) => {
  log.error("Fatal", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
