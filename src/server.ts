import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { AppConfig } from "./types.js";
import {
  loadCredentialsStatus,
  markCredentialsChecking,
  verifyCredentials,
} from "./credentials.js";
import { getDashboard, refreshDashboard } from "./discover.js";
import { log } from "./logger.js";
import {
  loadProfiles,
  resolveProfileId,
  type ProfileContext,
} from "./profiles.js";
import {
  loadSelections,
  saveSelections,
  type Selections,
} from "./selections.js";
import { upcomingSchedule } from "./schedule.js";
import { nextWindowOpen, nowInTz, targetBookingDate } from "./time.js";

const __dirname = fileURLToPath(new URL(".", import.meta.url));
const publicDir = join(__dirname, "..", "public");

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
  ".json": "application/json",
};

async function readBody(req: import("node:http").IncomingMessage): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  return Buffer.concat(chunks).toString("utf8");
}

function json(
  res: import("node:http").ServerResponse,
  status: number,
  body: unknown,
): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
  });
  res.end(payload);
}

function profileFromRequest(
  url: URL,
  body?: { profile?: string; profileId?: string },
): ProfileContext {
  return resolveProfileId(
    url.searchParams.get("profile") ?? body?.profile ?? body?.profileId,
  );
}

export function startServer(config: AppConfig, port = Number(process.env.PORT ?? 8787)): void {
  const refreshing = new Set<string>();
  const checkingCredentials = new Set<string>();

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

    try {
      if (req.method === "GET" && url.pathname === "/api/health") {
        return json(res, 200, { ok: true });
      }

      if (req.method === "GET" && url.pathname === "/api/profiles") {
        const profiles = loadProfiles().map((p) => {
          const credentials = loadCredentialsStatus(p);
          return {
            id: p.id,
            name: p.name,
            enabled: p.enabled,
            credentials: {
              level: credentials.level,
              label: credentials.label,
              emailMasked: credentials.emailMasked,
            },
          };
        });
        return json(res, 200, {
          profiles,
          active: resolveProfileId(url.searchParams.get("profile")).id,
        });
      }

      if (req.method === "GET" && url.pathname === "/api/credentials") {
        const profile = profileFromRequest(url);
        const status = loadCredentialsStatus(profile);
        if (checkingCredentials.has(profile.id)) status.checking = true;
        return json(res, 200, status);
      }

      if (req.method === "POST" && url.pathname === "/api/credentials/check") {
        const body = JSON.parse((await readBody(req)) || "{}") as {
          profile?: string;
          profileId?: string;
        };
        const profile = profileFromRequest(url, body);
        if (checkingCredentials.has(profile.id)) {
          return json(res, 409, {
            ok: false,
            error: "Credential check already in progress",
            credentials: markCredentialsChecking(profile),
          });
        }
        checkingCredentials.add(profile.id);
        try {
          const credentials = await verifyCredentials(config, profile);
          return json(res, 200, {
            ok: credentials.level === "green",
            credentials,
          });
        } finally {
          checkingCredentials.delete(profile.id);
        }
      }

      if (req.method === "GET" && url.pathname === "/api/dashboard") {
        const profile = profileFromRequest(url);
        const selections = loadSelections(config, profile);
        const dashboard = getDashboard(config, profile);
        const now = nowInTz(config.timezone);
        const schedule = upcomingSchedule(config, profile, 8);
        const next = schedule.find((s) => s.willRun) ?? schedule[0] ?? null;
        const credentials = loadCredentialsStatus(profile);
        if (checkingCredentials.has(profile.id)) credentials.checking = true;
        const profiles = loadProfiles().map((p) => ({
          id: p.id,
          name: p.name,
          enabled: p.enabled,
          credentials: {
            level: loadCredentialsStatus(p).level,
            label: loadCredentialsStatus(p).label,
            emailMasked: loadCredentialsStatus(p).emailMasked,
          },
        }));
        return json(res, 200, {
          orgId: config.orgId,
          timezone: config.timezone,
          bookingWindowDays: config.bookingWindowDays,
          windowOpenTime: config.windowOpenTime,
          now: now.toISO(),
          targetDate: targetBookingDate(config).toISODate(),
          nextWindowOpen: nextWindowOpen(config).toISO(),
          nextScheduled: next,
          schedule,
          programs: config.programs,
          selections,
          dashboard,
          credentials,
          profiles,
          activeProfile: { id: profile.id, name: profile.name },
          refreshing: refreshing.has(profile.id),
        });
      }

      if (req.method === "POST" && url.pathname === "/api/selections") {
        const body = JSON.parse(await readBody(req)) as Partial<Selections> & {
          profile?: string;
          profileId?: string;
        };
        const profile = profileFromRequest(url, body);
        const current = loadSelections(config, profile);
        const next: Selections = {
          programs: { ...current.programs, ...(body.programs ?? {}) },
          events: { ...current.events, ...(body.events ?? {}) },
          updatedAt: new Date().toISOString(),
        };
        for (const name of Object.keys(next.programs)) {
          if (!config.programs.some((p) => p.name === name)) {
            delete next.programs[name];
          }
        }
        saveSelections(next, profile);
        return json(res, 200, { ok: true, selections: next, profileId: profile.id });
      }

      if (req.method === "POST" && url.pathname === "/api/refresh") {
        const body = JSON.parse((await readBody(req)) || "{}") as {
          profile?: string;
          profileId?: string;
        };
        const profile = profileFromRequest(url, body);
        if (refreshing.has(profile.id)) {
          return json(res, 409, {
            ok: false,
            error: "Refresh already in progress",
            refreshing: true,
            profileId: profile.id,
            dashboard: getDashboard(config, profile),
          });
        }
        // Run in the background so OpenShift Route / proxy timeouts do not
        // return HTML 504 pages to the browser mid-scrape.
        refreshing.add(profile.id);
        void refreshDashboard(config, profile)
          .catch((err) => {
            log.error("Background refresh failed", {
              profileId: profile.id,
              error: err instanceof Error ? err.message : String(err),
            });
          })
          .finally(() => {
            refreshing.delete(profile.id);
          });
        return json(res, 202, {
          ok: true,
          started: true,
          refreshing: true,
          profileId: profile.id,
          dashboard: getDashboard(config, profile),
        });
      }

      let path = url.pathname === "/" ? "/index.html" : url.pathname;
      if (path.includes("..")) {
        res.writeHead(400);
        return res.end("Bad path");
      }
      const filePath = join(publicDir, path);
      const data = await readFile(filePath);
      res.writeHead(200, {
        "Content-Type": MIME[extname(filePath)] ?? "application/octet-stream",
      });
      res.end(data);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") {
        res.writeHead(404);
        return res.end("Not found");
      }
      log.error("HTTP error", {
        error: err instanceof Error ? err.message : String(err),
      });
      json(res, 500, {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  });

  server.listen(port, "0.0.0.0", () => {
    log.info(`Web UI listening on http://0.0.0.0:${port}`);
  });
}
