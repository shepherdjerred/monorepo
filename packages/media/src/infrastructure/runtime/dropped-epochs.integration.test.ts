import { expect, test } from "vitest";
import { startMediaTestPostgres } from "#testing/postgres.ts";

const HASH = "a".repeat(64);

test("the epoch columns are gone and the checks that named them still hold", async () => {
  const cluster = await startMediaTestPostgres();
  const db = cluster.database;
  try {
    expect(
      await db.$queryRaw`
        SELECT table_name, column_name FROM information_schema.columns
        WHERE table_schema = 'public'
          AND (column_name ILIKE '%epoch%' OR table_name = 'MediaRuntimeState')
      `,
    ).toEqual([]);

    // A check is tested before the foreign keys, so these rows need no parents.
    await expect(
      db.$executeRaw`
        INSERT INTO "SubtitleAsset"
          ("id", "assetId", "language", "providerId", "provenance", "matchingEvidence", "state", "qualityStatus", "storageKind")
        VALUES ('s', 'missing', 'en', 'test', '{}', '{}', 'installed', 'accepted', 'embedded')
      `,
    ).rejects.toThrow("SubtitleAsset_quality_contract");
    await expect(
      db.$executeRaw`
        INSERT INTO "NotificationDeliveryAttempt"
          ("id", "deliveryId", "attemptNumber", "state", "recipientFingerprint", "startedAt")
        VALUES ('n', 'missing', 0, 'running', 'test', NOW())
      `,
    ).rejects.toThrow("NotificationDeliveryAttempt_sequence_check");
    await expect(
      db.$executeRaw`
        INSERT INTO "MediaPublicationTransition"
          ("id", "attemptId", "filePlanHash", "intent", "intentHash")
        VALUES ('t', 'missing', ${HASH}, '{"schemaVersion":1,"transitionId":"other"}', ${HASH})
      `,
    ).rejects.toThrow("media_pub_transition_valid");
  } finally {
    await cluster.close();
  }
}, 60_000);
