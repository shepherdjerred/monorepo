import * as Sentry from "@sentry/bun";
import { ScheduleNotFoundError, type ScheduleHandle } from "@temporalio/client";
import { isTemporalUnavailableError } from "#lib/temporal-startup-connection.ts";
import { log } from "#observability/log.ts";
import { formatError } from "#shared/format-error.ts";
import type { TemporalNamespace } from "#shared/infra/temporal-namespace.ts";
import { retryUntilReady, type RetrySleep } from "#shared/startup-retry.ts";

type RetiredScheduleClient = {
  getHandle: (scheduleId: string) => Pick<ScheduleHandle, "delete">;
};

export async function deleteRetiredSchedules(
  client: RetiredScheduleClient,
  retiredSchedules: readonly { id: string }[],
  namespace: TemporalNamespace,
  sleep?: RetrySleep,
): Promise<void> {
  for (const { id: scheduleId } of retiredSchedules) {
    const handle = client.getHandle(scheduleId);
    await retryUntilReady({
      operation: async () => {
        try {
          await handle.delete();
        } catch (error: unknown) {
          // The earlier delete may have succeeded before its response was lost.
          if (error instanceof ScheduleNotFoundError) return;
          throw error;
        }
        log("info", "Deleted retired schedule", { namespace, scheduleId });
      },
      shouldRetry: isTemporalUnavailableError,
      isClosed: () => false,
      ...(sleep === undefined ? {} : { sleep }),
      onRetry: ({ attempt, delayMs, error }) => {
        log(
          "warning",
          "Temporal unavailable while deleting retired schedule; retrying",
          {
            namespace,
            scheduleId,
            attempt,
            delayMs,
            error: formatError(error),
          },
        );
      },
      onEscalate: ({ attempt }) => {
        Sentry.captureMessage(
          "Temporal retired-schedule deletion remains unavailable",
          {
            level: "warning",
            contexts: { schedule: { namespace, scheduleId, attempt } },
          },
        );
      },
    });
  }
}
