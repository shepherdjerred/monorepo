import {
  markDeletedMessages,
  type DeletionDetection,
} from "#shared/discord-archive/discord-archive-deletion.ts";
import type { CurrentMessage } from "#shared/discord-archive/discord-archive-schemas.ts";
import { discordArchiveDeletedMessagesDetectedTotal } from "#observability/metrics-discord-archive.ts";

/** Marks newly deleted messages and counts them against the guild's metric. */
export function detectDeletedMessages(
  guild: string,
  projection: readonly CurrentMessage[],
  detection: DeletionDetection,
): CurrentMessage[] {
  const result = markDeletedMessages(projection, detection);
  discordArchiveDeletedMessagesDetectedTotal.inc(
    { guild },
    result.newlyDeletedCount,
  );
  return result.projection;
}
