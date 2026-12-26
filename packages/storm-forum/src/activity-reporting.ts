import * as Sentry from "@sentry/bun";
import type { BunOptions } from "@sentry/bun";
import { reportingOptionsFromEnv } from "@shepherdjerred/bugsink-config/server";
import { ApplicationFailure } from "@temporalio/activity";

export type ForumActivityName =
  | "importStormForumErrors"
  | "maintainStormForum"
  | "publishForumAnnouncement";

export function createForumErrorOptions(environment: string): BunOptions {
  return reportingOptionsFromEnv(Bun.env, environment);
}

export function captureForumActivityError(
  activity: ForumActivityName,
  error: unknown,
): void {
  Sentry.captureException(error, { tags: { activity } });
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
