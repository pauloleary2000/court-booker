import { config as loadEnv } from "dotenv";
import { loadConfig } from "./config.js";
import { loadCredentialsStatus, verifyCredentials } from "./credentials.js";
import { log } from "./logger.js";
import { runBookingPass } from "./book.js";
import {
  enabledProfiles,
  loadProfiles,
  migrateLegacyProfileData,
  resolveProfileId,
} from "./profiles.js";
import { runScheduler } from "./scheduler.js";
import { startServer } from "./server.js";

loadEnv();

async function main(): Promise<void> {
  const once = process.argv.includes("--once");
  const profileArgIdx = process.argv.indexOf("--profile");
  const profileArg =
    profileArgIdx >= 0 ? process.argv[profileArgIdx + 1] : process.env.PROFILE_ID;

  migrateLegacyProfileData();
  const config = loadConfig();
  const profiles = loadProfiles();

  log.info("Court Reserve Event Auto-Booker", {
    orgId: config.orgId,
    programs: config.programs.map((p) => p.name),
    profiles: profiles.map((p) => ({
      id: p.id,
      name: p.name,
      enabled: p.enabled,
    })),
    mode: once ? "once" : "scheduler+ui",
  });

  if (once) {
    const targets = profileArg
      ? [resolveProfileId(profileArg)]
      : enabledProfiles();
    let failed = false;
    for (const profile of targets) {
      const summary = await runBookingPass(config, profile);
      if (summary.error) failed = true;
    }
    if (failed) process.exitCode = 1;
    return;
  }

  startServer(config);

  for (const profile of enabledProfiles()) {
    const existing = loadCredentialsStatus(profile);
    if (existing.level !== "green") {
      void verifyCredentials(config, profile).catch((err) => {
        log.warn("Startup credential check error", {
          profileId: profile.id,
          error: err instanceof Error ? err.message : String(err),
        });
      });
    }
  }

  await runScheduler(config);
}

main().catch((err) => {
  log.error("Fatal", { error: err instanceof Error ? err.message : String(err) });
  process.exit(1);
});
