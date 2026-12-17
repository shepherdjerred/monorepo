import * as Sentry from "@sentry/bun";
import { restoreDiscordArchiveSnapshotMetrics } from "#activities/discord-archive/discord-archive-snapshot.ts";
import { GUILD_PROFILES } from "#shared/discord-archive/guild-profiles.ts";
import { formatError } from "#shared/format-error.ts";
import { isTransientStorageError } from "#shared/infra/s3.ts";
import { retryUntilReady } from "#shared/startup-retry.ts";
import { log as jsonLog } from "#observability/log.ts";

export async function restoreDiscordArchiveMetricsAfterWorkerStart(
  isClosed: () => boolean,
): Promise<void> {
  try {
    const result = await retryUntilReady({
      operation: async () => {
        for (const profile of GUILD_PROFILES) {
          await restoreDiscordArchiveSnapshotMetrics(profile);
        }
      },
      shouldRetry: isTransientStorageError,
      isClosed,
      onRetry: ({ attempt, delayMs, error }) => {
        jsonLog(
          "error",
          "Discord archive snapshot metric restoration failed; retrying",
          { attempt, delayMs, error: formatError(error) },
        );
      },
      onEscalate: ({ attempt, error }) => {
        Sentry.captureMessage(
          `Discord archive snapshot metric restoration has failed ${String(attempt)} consecutive times (latest error: ${formatError(error)}); still retrying`,
          "warning",
        );
      },
    });
    if (result === "succeeded") {
      jsonLog("info", "Discord archive snapshot metric restoration completed");
    }
  } catch (error: unknown) {
    Sentry.captureException(error);
    jsonLog(
      "error",
      "Discord archive snapshot metric restoration failed; archive operations fail closed while other queues continue",
      { error: formatError(error) },
    );
  }
}
