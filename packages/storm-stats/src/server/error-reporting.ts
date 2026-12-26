import * as Sentry from "@sentry/bun";
import type { BunOptions } from "@sentry/bun";
import { reportingOptionsFromEnv } from "@shepherdjerred/bugsink-config/server";

const SAFE_SQLITE_CODE_PATTERN = /^SQLITE_[A-Z0-9_]{1,64}$/u;

export type SqliteErrorMeta = {
  readonly sqliteCode?: string;
  readonly sqliteErrno?: number;
};

function readSafeSqliteCode(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_SQLITE_CODE_PATTERN.test(value)
    ? value
    : undefined;
}

function readRecordField(target: object, key: string): unknown {
  return Reflect.get(target, key);
}

/** Extracts bounded non-PII SQLite error metadata (`code`, `errno`) from an error chain. */
export function extractSqliteErrorMeta(
  error: unknown,
  seen = new Set<unknown>(),
): SqliteErrorMeta {
  if (typeof error !== "object" || error === null || seen.has(error)) {
    return {};
  }
  seen.add(error);

  const code = readSafeSqliteCode(readRecordField(error, "code"));
  const rawErrno = readRecordField(error, "errno");
  const isSqlite =
    code !== undefined || readRecordField(error, "name") === "SQLiteError";
  const errno =
    isSqlite && typeof rawErrno === "number" && Number.isInteger(rawErrno)
      ? rawErrno
      : undefined;

  if (code !== undefined || errno !== undefined) {
    return {
      ...(code === undefined ? {} : { sqliteCode: code }),
      ...(errno === undefined ? {} : { sqliteErrno: errno }),
    };
  }

  const cause = readRecordField(error, "cause");
  return cause === undefined ? {} : extractSqliteErrorMeta(cause, seen);
}

export function createStormStatsErrorOptions(environment: string): BunOptions {
  return reportingOptionsFromEnv(Bun.env, environment);
}

export function captureStormStatsError(error: unknown): void {
  Sentry.captureException(error);
}

export function logStormStatsRequestError(path: string, error: Error): void {
  console.error(
    JSON.stringify({
      level: "error",
      service: "storm-stats",
      path,
      error: error.message,
      ...extractSqliteErrorMeta(error),
    }),
  );
}
