import { appendFileSync, mkdirSync } from "node:fs";
import { dirname, join } from "node:path";

const dataDir = process.env.DATA_DIR ?? "./data";
const logFile = join(dataDir, "booker.log");

function ensureLogDir(): void {
  mkdirSync(dirname(logFile), { recursive: true });
}

function stamp(): string {
  return new Date().toISOString();
}

function write(level: string, message: string, meta?: unknown): void {
  const line =
    meta === undefined
      ? `[${stamp()}] ${level} ${message}`
      : `[${stamp()}] ${level} ${message} ${JSON.stringify(meta)}`;
  console.log(line);
  try {
    ensureLogDir();
    appendFileSync(logFile, `${line}\n`);
  } catch {
    // console already emitted; disk log is best-effort
  }
}

export const log = {
  info: (message: string, meta?: unknown) => write("INFO", message, meta),
  warn: (message: string, meta?: unknown) => write("WARN", message, meta),
  error: (message: string, meta?: unknown) => write("ERROR", message, meta),
};

export function getDataDir(): string {
  mkdirSync(dataDir, { recursive: true });
  return dataDir;
}
