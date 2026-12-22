import * as Sentry from "@sentry/bun";
import type { BunOptions, ErrorEvent, EventHint } from "@sentry/bun";
import {
  privateServerErrorOptions,
  sanitizeServerError,
} from "@shepherdjerred/bugsink-config/server";

const REDACTED_MESSAGE = "Storm stats error (details redacted)";
const SAFE_SQLITE_CODE_PATTERN = /^SQLITE_[A-Z0-9_]{1,64}$/u;
const SAFE_ERRNO_TAG_PATTERN = /^-?\d{1,5}$/u;

export type SqliteErrorMeta = {
  readonly sqliteCode?: string;
  readonly sqliteErrno?: number;
};

function readSafeSqliteCode(value: unknown): string | undefined {
  return typeof value === "string" && SAFE_SQLITE_CODE_PATTERN.test(value)
    ? value
    : undefined;
}

function readSafeSqliteErrnoTag(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isInteger(value)) {
    return String(value);
  }
  return typeof value === "string" && SAFE_ERRNO_TAG_PATTERN.test(value)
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

export function extractSqliteErrorTags(error: unknown): Record<string, string> {
  const meta = extractSqliteErrorMeta(error);
  const tags: Record<string, string> = {};
  if (meta.sqliteCode !== undefined) {
    tags["sqliteCode"] = meta.sqliteCode;
  }
  if (meta.sqliteErrno !== undefined) {
    tags["sqliteErrno"] = String(meta.sqliteErrno);
  }
  return tags;
}

export function sanitizeStormStatsError(
  event: ErrorEvent,
  hint?: EventHint,
): ErrorEvent {
  const existingTags = event.tags;
  const hintTags = extractSqliteErrorTags(hint?.originalException);
  const sqliteCode =
    hintTags["sqliteCode"] ?? readSafeSqliteCode(existingTags?.["sqliteCode"]);
  const sqliteErrno =
    hintTags["sqliteErrno"] ??
    readSafeSqliteErrnoTag(existingTags?.["sqliteErrno"]);

  const sanitized = sanitizeServerError(event, REDACTED_MESSAGE);
  const safeTags: Record<string, string> = {};
  if (sqliteCode !== undefined) {
    safeTags["sqliteCode"] = sqliteCode;
  }
  if (sqliteErrno !== undefined) {
    safeTags["sqliteErrno"] = sqliteErrno;
  }
  if (Object.keys(safeTags).length > 0) {
    sanitized.tags = safeTags;
  }
  return sanitized;
}

export function createStormStatsErrorOptions(environment: string): BunOptions {
  return {
    ...privateServerErrorOptions(environment, REDACTED_MESSAGE),
    beforeSend: (event: ErrorEvent, hint: EventHint) =>
      sanitizeStormStatsError(event, hint),
  };
}

export function captureStormStatsError(error: unknown): void {
  const tags = extractSqliteErrorTags(error);
  if (Object.keys(tags).length > 0) {
    Sentry.captureException(error, { tags });
  } else {
    Sentry.captureException(error);
  }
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
