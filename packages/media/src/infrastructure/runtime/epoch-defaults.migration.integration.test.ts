import { expect, test } from "vitest";
import { startMediaTestPostgres } from "#testing/postgres.ts";

/** Every column old pods still compare with 0, which new code no longer writes. */
const COLUMNS = [
  "AcquisitionAttempt.recoveryEpoch",
  "LibraryAsset.ownershipEpoch",
  "MediaIntent.automationEpoch",
  "MediaPublicationTransition.birthEpoch",
  "MediaSubtitlePolicyVersion.recoveryEpoch",
  "NotificationDelivery.recoveryEpoch",
  "NotificationDeliveryAttempt.recoveryEpoch",
  "SubtitleAsset.ownershipEpoch",
  "Torrent.ownershipEpoch",
  "UpgradeCleanup.recoveryEpoch",
];

test("the unused columns default to 0 for old pods, and stored values stay", async () => {
  const cluster = await startMediaTestPostgres();
  const db = cluster.database;
  const insert = async (title: string) => {
    await db.$executeRaw`
      WITH media AS (
        INSERT INTO "MediaItem" ("id", "kind", "title", "updatedAt")
        VALUES (${title}, 'movie', ${title}, NOW()) RETURNING "id"
      )
      INSERT INTO "MediaIntent" ("mediaId", "edition", "editionRootId", "updatedAt")
      SELECT "id", 'default', "id", NOW() FROM media
    `;
  };
  const epochs = () => db.$queryRaw`
    SELECT "mediaId", "automationEpoch" FROM "MediaIntent" ORDER BY "mediaId"
  `;
  try {
    // The default this column had before the migration.
    await db.$executeRaw`
      ALTER TABLE "MediaIntent" ALTER COLUMN "automationEpoch" SET DEFAULT -1
    `;
    await insert("a-old");
    expect(await epochs()).toEqual([{ mediaId: "a-old", automationEpoch: -1 }]);
    cluster.applyMigration("20261225000200_epoch_defaults");
    await insert("b-new");
    expect(await epochs()).toEqual([
      { mediaId: "a-old", automationEpoch: -1 },
      { mediaId: "b-new", automationEpoch: 0 },
    ]);
    const defaults = await db.$queryRaw`
      SELECT table_name || '.' || column_name AS "column", column_default AS "value"
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND column_name IN ('automationEpoch', 'ownershipEpoch', 'recoveryEpoch', 'birthEpoch')
        AND table_name <> 'MediaRuntimeState'
      ORDER BY 1
    `;
    expect(defaults).toEqual(COLUMNS.map((column) => ({ column, value: "0" })));
  } finally {
    await cluster.close();
  }
}, 60_000);
