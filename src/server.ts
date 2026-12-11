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

export function startServer(config: AppConfig, port = Number(process.env.PORT ?? 8787)): void {
  let refreshing = false;
  let checkingCredentials = false;

  const server = createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", `http://${req.headers.host ?? "localhost"}`);

    try {
      if (req.method === "GET" && url.pathname === "/api/health") {
        return json(res, 200, { ok: true });
      }

      if (req.method === "GET" && url.pathname === "/api/credentials") {
        const status = loadCredentialsStatus();
        if (checkingCredentials) status.checking = true;
        return json(res, 200, status);
      }

      if (req.method === "POST" && url.pathname === "/api/credentials/check") {
        if (checkingCredentials) {
          return json(res, 409, {
            ok: false,
            error: "Credential check already in progress",
            credentials: markCredentialsChecking(),
          });
        }
        checkingCredentials = true;
        try {
          const credentials = await verifyCredentials(config);
          return json(res, 200, { ok: credentials.level === "green", credentials });
        } finally {
          checkingCredentials = false;
        }
      }

      if (req.method === "GET" && url.pathname === "/api/dashboard") {
        const selections = loadSelections(config);
        const dashboard = getDashboard(config);
        const now = nowInTz(config.timezone);
        const schedule = upcomingSchedule(config, 8);
        const next = schedule.find((s) => s.willRun) ?? schedule[0] ?? null;
        const credentials = loadCredentialsStatus();
        if (checkingCredentials) credentials.checking = true;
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
          refreshing,
        });
      }

      if (req.method === "POST" && url.pathname === "/api/selections") {
        const body = JSON.parse(await readBody(req)) as Partial<Selections>;
        const current = loadSelections(config);
        const next: Selections = {
          programs: { ...current.programs, ...(body.programs ?? {}) },
          events: { ...current.events, ...(body.events ?? {}) },
          updatedAt: new Date().toISOString(),
        };
        // Only keep known programs
        for (const name of Object.keys(next.programs)) {
          if (!config.programs.some((p) => p.name === name)) delete next.programs[name];
        }
        saveSelections(next);
        return json(res, 200, { ok: true, selections: next });
      }

      if (req.method === "POST" && url.pathname === "/api/refresh") {
        if (refreshing) {
          return json(res, 409, { ok: false, error: "Refresh already in progress" });
        }
        refreshing = true;
        try {
          const dashboard = await refreshDashboard(config);
          return json(res, 200, { ok: true, dashboard });
        } finally {
          refreshing = false;
        }
      }

      // Static files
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
