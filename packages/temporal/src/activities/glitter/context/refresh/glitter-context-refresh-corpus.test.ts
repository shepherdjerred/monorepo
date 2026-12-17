import { describe, expect, test } from "vitest";
import {
  freshCompletenessFields,
  testObservation,
} from "#shared/discord-archive/testing/discord-archive-fixtures.ts";
import { markDeletedMessages } from "#shared/discord-archive/discord-archive-deletion.ts";
import {
  mergeCurrentProjection,
  projectionChecksum,
  serializeProjection,
  sha256,
} from "#shared/discord-archive/discord-archive-projection.ts";
import type { ProjectionSchemaVersion } from "#shared/discord-archive/discord-archive-schemas.ts";
import {
  loadVerifiedGlitterCorpusWithReader,
  type GlitterCorpusObjectReader,
} from "./glitter-context-refresh-corpus.ts";

const GUILD_ID = "208425771172102144";
const PINNED_SNAPSHOT_ID = "00000000-0000-4000-8000-000000000001";
const LATEST_SNAPSHOT_ID = "00000000-0000-4000-8000-000000000002";
const CREATED_AT = "2026-07-30T00:00:00.000Z";

function jsonBytes(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value, null, 2)}\n`);
}

function snapshotBytes(snapshotId: string): Uint8Array {
  const inventoryKey = `guilds/${GUILD_ID}/inventories/test.json`;
  const inventorySha256 = "a".repeat(64);
  return jsonBytes({
    schemaVersion: 1,
    snapshotId,
    guildId: GUILD_ID,
    createdAt: CREATED_AT,
    inventoryObject: {
      key: inventoryKey,
      sha256: inventorySha256,
      receipt: {
        store: "seaweedfs",
        bucket: "glitter-corpus",
        key: inventoryKey,
        sha256: inventorySha256,
        etag: '"inventory"',
        writtenAt: CREATED_AT,
      },
    },
    channelManifestObjects: [],
    expectedChannelIds: [],
    completeChannelIds: [],
    uniqueMessageCount: 0,
    complete: true,
  });
}

function latestPointerBytes(input: {
  snapshotKey: string;
  snapshotSha256: string;
}): Uint8Array {
  return jsonBytes({
    schemaVersion: 1,
    guildId: GUILD_ID,
    snapshotId: LATEST_SNAPSHOT_ID,
    snapshotKey: input.snapshotKey,
    snapshotSha256: input.snapshotSha256,
    publishedAt: "2026-07-30T01:00:00.000Z",
  });
}

function memoryReader(objects: ReadonlyMap<string, Uint8Array>): {
  reader: GlitterCorpusObjectReader;
  reads: string[];
} {
  const reads: string[] = [];
  return {
    reads,
    reader: {
      readRequired: async (key) => {
        reads.push(key);
        const bytes = objects.get(key);
        if (bytes === undefined) {
          throw new Error(`missing object ${key}`);
        }
        return bytes;
      },
      readVerified: async (key, expectedSha256) => {
        reads.push(key);
        const bytes = objects.get(key);
        if (bytes === undefined) {
          throw new Error(`missing object ${key}`);
        }
        const actualSha256 = sha256(bytes);
        if (actualSha256 !== expectedSha256) {
          throw new Error(
            `checksum mismatch for ${key}: expected ${expectedSha256}, got ${actualSha256}`,
          );
        }
        return bytes;
      },
    },
  };
}

describe("verified Glitter context corpus snapshot selection", () => {
  test("loads an exact immutable pin without consulting the latest pointer", async () => {
    const pinnedKey = `guilds/${GUILD_ID}/snapshots/${PINNED_SNAPSHOT_ID}.json`;
    const latestKey = `guilds/${GUILD_ID}/snapshots/${LATEST_SNAPSHOT_ID}.json`;
    const pointerKey = `guilds/${GUILD_ID}/snapshots/latest.json`;
    const pinnedBytes = snapshotBytes(PINNED_SNAPSHOT_ID);
    const latestBytes = snapshotBytes(LATEST_SNAPSHOT_ID);
    const { reader, reads } = memoryReader(
      new Map([
        [pinnedKey, pinnedBytes],
        [latestKey, latestBytes],
        [
          pointerKey,
          latestPointerBytes({
            snapshotKey: latestKey,
            snapshotSha256: sha256(latestBytes),
          }),
        ],
      ]),
    );

    const result = await loadVerifiedGlitterCorpusWithReader({
      guildId: GUILD_ID,
      snapshot: {
        snapshotId: PINNED_SNAPSHOT_ID,
        snapshotSha256: sha256(pinnedBytes),
      },
      reader,
    });

    expect(result.reference).toEqual({
      snapshotId: PINNED_SNAPSHOT_ID,
      snapshotKey: pinnedKey,
      snapshotSha256: sha256(pinnedBytes),
    });
    expect(result.snapshot.snapshotId).toBe(PINNED_SNAPSHOT_ID);
    expect(reads).toEqual([pinnedKey]);
  });

  test("uses and verifies the latest pointer when no pin is supplied", async () => {
    const latestKey = `guilds/${GUILD_ID}/snapshots/${LATEST_SNAPSHOT_ID}.json`;
    const pointerKey = `guilds/${GUILD_ID}/snapshots/latest.json`;
    const latestBytes = snapshotBytes(LATEST_SNAPSHOT_ID);
    const { reader, reads } = memoryReader(
      new Map([
        [latestKey, latestBytes],
        [
          pointerKey,
          latestPointerBytes({
            snapshotKey: latestKey,
            snapshotSha256: sha256(latestBytes),
          }),
        ],
      ]),
    );

    const result = await loadVerifiedGlitterCorpusWithReader({
      guildId: GUILD_ID,
      reader,
    });

    expect(result.snapshot.snapshotId).toBe(LATEST_SNAPSHOT_ID);
    expect(reads).toEqual([pointerKey, latestKey]);
  });

  test("fails closed when the pinned checksum does not match", async () => {
    const pinnedKey = `guilds/${GUILD_ID}/snapshots/${PINNED_SNAPSHOT_ID}.json`;
    const { reader } = memoryReader(
      new Map([[pinnedKey, snapshotBytes(PINNED_SNAPSHOT_ID)]]),
    );

    await expect(
      loadVerifiedGlitterCorpusWithReader({
        guildId: GUILD_ID,
        snapshot: {
          snapshotId: PINNED_SNAPSHOT_ID,
          snapshotSha256: "f".repeat(64),
        },
        reader,
      }),
    ).rejects.toThrow("checksum mismatch");
  });

  test("fails closed when the pinned object contains another snapshot", async () => {
    const pinnedKey = `guilds/${GUILD_ID}/snapshots/${PINNED_SNAPSHOT_ID}.json`;
    const bytes = snapshotBytes(LATEST_SNAPSHOT_ID);
    const { reader } = memoryReader(new Map([[pinnedKey, bytes]]));

    await expect(
      loadVerifiedGlitterCorpusWithReader({
        guildId: GUILD_ID,
        snapshot: {
          snapshotId: PINNED_SNAPSHOT_ID,
          snapshotSha256: sha256(bytes),
        },
        reader,
      }),
    ).rejects.toThrow(
      `snapshot object ${pinnedKey} contains snapshot ${LATEST_SNAPSHOT_ID}`,
    );
  });
});

function archivedMessage(channelId: string, messageId: string) {
  return testObservation({
    guildId: GUILD_ID,
    channelId,
    messageId,
    observedAt: CREATED_AT,
  });
}

function storedObject(key: string, bytes: Uint8Array) {
  const digest = sha256(bytes);
  return {
    key,
    sha256: digest,
    receipt: {
      store: "seaweedfs",
      bucket: "glitter-corpus",
      key,
      sha256: digest,
      etag: '"object"',
      writtenAt: CREATED_AT,
    },
  };
}

function channelObjects(input: {
  channelId: string;
  schemaVersion: ProjectionSchemaVersion;
  deleteMessageId?: string;
}) {
  const snapshotId = `00000000-0000-4000-8001-${input.channelId.padStart(12, "0")}`;
  const merged = mergeCurrentProjection(
    [],
    ["10", "20"].map((suffix) =>
      archivedMessage(input.channelId, `${input.channelId}${suffix}`),
    ),
  );
  const projection =
    input.deleteMessageId === undefined
      ? merged
      : markDeletedMessages(merged, {
          observedMessageIds: new Set(
            merged
              .map((message) => message.messageId)
              .filter((id) => id !== input.deleteMessageId),
          ),
          provenContiguousFrom: null,
          detectedAt: CREATED_AT,
          detectedInSnapshotId: snapshotId,
        }).projection;
  const projectionBytes = new TextEncoder().encode(
    serializeProjection(projection, input.schemaVersion),
  );
  const projectionKey = `projections/${input.channelId}.ndjson`;
  const manifestBytes = jsonBytes({
    schemaVersion: input.schemaVersion,
    snapshotId,
    ...freshCompletenessFields({
      guildId: GUILD_ID,
      channelId: input.channelId,
      verifiedAt: CREATED_AT,
      upperBoundMessageId: `${input.channelId}20`,
    }),
    seedObservationCount: 0,
    duplicateObservationCount: 0,
    observationCount: 2,
    uniqueMessageCount: 2,
    oldestMessageId: `${input.channelId}10`,
    newestMessageId: `${input.channelId}20`,
    projectionObjectKey: projectionKey,
    projectionSha256: projectionChecksum(projection, input.schemaVersion),
    complete: true,
  });
  const manifestKey = `states/${input.channelId}.json`;
  return {
    manifestObject: storedObject(manifestKey, manifestBytes),
    objects: [
      [manifestKey, manifestBytes],
      [projectionKey, projectionBytes],
    ] as const,
  };
}

describe("verified Glitter context corpus deleted messages", () => {
  test("verifies tombstones against the stored count but excludes them from the corpus", async () => {
    const legacy = channelObjects({ channelId: "1", schemaVersion: 1 });
    const current = channelObjects({
      channelId: "2",
      schemaVersion: 2,
      deleteMessageId: "210",
    });
    const snapshotKey = `guilds/${GUILD_ID}/snapshots/${PINNED_SNAPSHOT_ID}.json`;
    const pinnedBytes = jsonBytes({
      // Reuse the empty-snapshot shape and fill in the channels.
      ...JSON.parse(
        new TextDecoder().decode(snapshotBytes(PINNED_SNAPSHOT_ID)),
      ),
      channelManifestObjects: [legacy.manifestObject, current.manifestObject],
      expectedChannelIds: ["1", "2"],
      completeChannelIds: ["1", "2"],
      uniqueMessageCount: 4,
    });
    const { reader } = memoryReader(
      new Map([
        [snapshotKey, pinnedBytes],
        ...legacy.objects,
        ...current.objects,
      ]),
    );

    const result = await loadVerifiedGlitterCorpusWithReader({
      guildId: GUILD_ID,
      snapshot: {
        snapshotId: PINNED_SNAPSHOT_ID,
        snapshotSha256: sha256(pinnedBytes),
      },
      reader,
    });

    expect(result.snapshot.uniqueMessageCount).toBe(4);
    expect(result.messages.map((message) => message.messageId)).toEqual([
      "110",
      "120",
      "220",
    ]);
    expect(result.messages.every((message) => message.deletion === null)).toBe(
      true,
    );
  });
});
