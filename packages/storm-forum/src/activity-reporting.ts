import * as Sentry from "@sentry/bun";
import type { BunOptions, ErrorEvent, EventHint } from "@sentry/bun";
import {
  privateServerErrorOptions,
  sanitizeServerError,
} from "@shepherdjerred/bugsink-config/server";
import { ApplicationFailure } from "@temporalio/activity";
import { PhpOperationError } from "./process.ts";

const REDACTED_MESSAGE = "Forum activity error (details redacted)";
const SAFE_ACTIVITIES = new Set([
  "importStormForumErrors",
  "maintainStormForum",
  "publishForumAnnouncement",
]);
const SAFE_EXIT_CODE_PATTERN = /^-?\d{1,5}$/u;

export type ForumActivityName =
  | "importStormForumErrors"
  | "maintainStormForum"
  | "publishForumAnnouncement";

function readSafeExitCodeTag(value: unknown): string | undefined {
  if (typeof value === "number" && Number.isInteger(value)) {
    return String(value);
  }
  return typeof value === "string" && SAFE_EXIT_CODE_PATTERN.test(value)
    ? value
    : undefined;
}

/** Extracts a bounded integer process exit code from direct, wrapped, or aggregated errors. */
export function extractForumExitCode(
  error: unknown,
  seen = new Set<unknown>(),
): string | undefined {
  if (typeof error !== "object" || error === null || seen.has(error)) {
    return undefined;
  }
  seen.add(error);
  if (error instanceof PhpOperationError) {
    return String(error.exitCode);
  }
  const direct = readSafeExitCodeTag(Reflect.get(error, "exitCode"));
  if (direct !== undefined) {
    return direct;
  }
  if (error instanceof AggregateError) {
    for (const item of error.errors) {
      const nested = extractForumExitCode(item, seen);
      if (nested !== undefined) {
        return nested;
      }
    }
  }
  const cause: unknown = Reflect.get(error, "cause");
  return cause === undefined ? undefined : extractForumExitCode(cause, seen);
}

export function sanitizeForumError(
  event: ErrorEvent,
  hint?: EventHint,
): ErrorEvent {
  const rawActivity = event.tags?.["activity"];
  const safeActivity =
    typeof rawActivity === "string" && SAFE_ACTIVITIES.has(rawActivity)
      ? rawActivity
      : undefined;
  const safeExitCode =
    extractForumExitCode(hint?.originalException) ??
    readSafeExitCodeTag(event.tags?.["exitCode"]);

  const sanitized = sanitizeServerError(event, REDACTED_MESSAGE);
  const safeTags: Record<string, string> = {};
  if (safeActivity !== undefined) {
    safeTags["activity"] = safeActivity;
  }
  if (safeExitCode !== undefined) {
    safeTags["exitCode"] = safeExitCode;
  }
  if (Object.keys(safeTags).length > 0) {
    sanitized.tags = safeTags;
  }
  return sanitized;
}

export function createForumErrorOptions(environment: string): BunOptions {
  return {
    ...privateServerErrorOptions(environment, REDACTED_MESSAGE),
    beforeSend: (event: ErrorEvent, hint: EventHint) =>
      sanitizeForumError(event, hint),
  };
}

export function captureForumActivityError(
  activity: ForumActivityName,
  error: unknown,
): void {
  const exitCode = extractForumExitCode(error);
  Sentry.captureException(error, {
    tags: {
      activity,
      ...(exitCode === undefined ? {} : { exitCode }),
    },
  });
}

/** Keep Temporal's failure semantics while reporting unexpected activity failures. */
export async function reportForumActivity<T>(
  action: () => Promise<T>,
  report: (error: unknown) => void,
): Promise<T> {
  try {
    return await action();
  } catch (error) {
    if (!(error instanceof ApplicationFailure && error.nonRetryable === true)) {
      report(error);
    }
    throw error;
  }
}
