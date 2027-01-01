import { Context } from "@temporalio/activity";
import type { z } from "zod/v4";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import {
  GuildInventorySchema,
  GuildSnapshotSchema,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import { compareSnowflakes } from "#shared/discord-archive/discord-archive-projection.ts";
import {
  discordArchiveLastSnapshotTimestampSeconds,
  discordArchiveSnapshotMetricsConfigured,
  discordArchiveSnapshotMessages,
} from "#observability/metrics-discord-archive.ts";
import {
  DailyBaselineSchema,
  FinalizeSnapshotInputSchema,
  type DailyBaseline,
} from "#shared/discord-archive/discord-archive-activity-types.ts";
import {
  resolveGuildProfile,
  type GuildKey,
} from "#shared/discord-archive/guild-profiles.ts";
import type { GuildProfile } from "#shared/discord-archive/guild-profile-registry.ts";
import { jsonBytes, loadStateManifest } from "./discord-archive-io.ts";
import { createArchiveStore } from "./discord-archive-store.ts";
import {
  loadLatestPointerSnapshot,
  publishLatestSnapshotPointer,
  putImmutableObject,
  readObject,
  readRequiredObject,
  readSnapshotInventory,
  readVerifiedObject,
} from "./discord-archive-storage.ts";
import { verifyDiscordArchiveSnapshotGraph } from "./discord-archive-recovery.ts";
import {
  restoreStructureMetrics,
  verifyGuildStructureObjects,
} from "./discord-archive-structure.ts";

const SHARED_STORAGE_ENVIRONMENT = [
  "DISCORD_ARCHIVE_S3_ENDPOINT",
  "DISCORD_ARCHIVE_S3_ACCESS_KEY_ID",
  "DISCORD_ARCHIVE_S3_SECRET_ACCESS_KEY",
] as const;

const FINALIZATION_HEARTBEAT_INTERVAL_MS = 10_000;

/**
 * Restores one guild's snapshot gauges from its published `latest.json` after
 * a worker restart. A guild whose bucket is not configured on this worker is
 * reported through the `configured` gauge and skipped; the others continue.
 */
export async function restoreDiscordArchiveSnapshotMetrics(
  profile: GuildProfile,
): Promise<void> {
  const configured = [...SHARED_STORAGE_ENVIRONMENT, profile.bucketEnv].every(
    (name) => {
      const value = Bun.env[name];
      return value !== undefined && value !== "";
    },
  );
  discordArchiveSnapshotMetricsConfigured.set(
    { guild: profile.key },
    configured ? 1 : 0,
  );
  if (!configured) {
    return;
  }
  const store = createArchiveStore(profile);
  const pointerKey = `guilds/${profile.guildId}/snapshots/latest.json`;
  const pointerBytes = await readObject({ store, key: pointerKey });
  if (pointerBytes === undefined) {
    return;
  }
  const { snapshot } = await loadLatestPointerSnapshot({
    store,
    pointerBytes,
    expectedGuildId: profile.guildId,
  });
  discordArchiveSnapshotMessages.set(
    { guild: profile.key },
    snapshot.uniqueMessageCount,
  );
  discordArchiveLastSnapshotTimestampSeconds.set(
    { guild: profile.key },
    Date.parse(snapshot.createdAt) / 1000,
  );
  if (snapshot.structureObject !== null) {
    await restoreStructureMetrics({
      store,
      guild: profile.key,
      structureObject: snapshot.structureObject,
    });
  }
}

export async function finalizeDiscordArchiveSnapshot(
  rawInput: z.input<typeof FinalizeSnapshotInputSchema>,
) {
  const input = FinalizeSnapshotInputSchema.parse(rawInput);
  const profile = resolveGuildProfile(input.guild);
  // Version 1 has no structure object, so a guild that captures none keeps
  // writing exactly the snapshot document it always has. The stored bytes come
  // from this document; the parsed snapshot normalizes version 1 to an
  // explicit `structureObject: null` for readers and would not re-parse as v1.
  const snapshotDocument = {
    ...(input.structureObject === null
      ? { schemaVersion: 1 }
      : { schemaVersion: 2, structureObject: input.structureObject }),
    snapshotId: input.snapshotId,
    guildId: profile.guildId,
    createdAt: input.createdAt,
    inventoryObject: input.inventoryObject,
    channelManifestObjects: input.channelStates.map(
      (state) => state.manifestObject,
    ),
    expectedChannelIds: input.expectedChannelIds.toSorted(compareSnowflakes),
    completeChannelIds: input.channelStates
      .map((state) => state.channelId)
      .toSorted(compareSnowflakes),
    uniqueMessageCount: input.channelStates.reduce(
      (total, state) => total + state.uniqueMessageCount,
      0,
    ),
    complete: true,
  };
  const snapshot = GuildSnapshotSchema.parse(snapshotDocument);
  if (profile.captureStructure !== (input.structureObject !== null)) {
    throw new Error(
      `guild ${profile.key} captureStructure=${String(profile.captureStructure)} but the snapshot ${input.structureObject === null ? "has no" : "carries a"} structure object`,
    );
  }
  const store = createArchiveStore(profile);
  const activityContext = Context.current();
  let progress: {
    phase: string;
    manifestKey: string | null;
    verifiedChannels: number;
    totalChannels: number;
    lineageStateCount?: number;
  } = {
    phase: "verify-snapshot",
    manifestKey: null,
    verifiedChannels: 0,
    totalChannels: snapshot.channelManifestObjects.length,
  };
  return await withActivityHeartbeat(
    {
      intervalMs: FINALIZATION_HEARTBEAT_INTERVAL_MS,
      immediate: true,
      heartbeat: () => {
        activityContext.heartbeat(progress);
      },
    },
    async () => {
      const inventoryBytes = await readVerifiedObject({
        store,
        key: snapshot.inventoryObject.key,
        expectedSha256: snapshot.inventoryObject.sha256,
      });
      const inventory = GuildInventorySchema.parse(
        JSON.parse(new TextDecoder().decode(inventoryBytes)),
      );
      if (
        inventory.guildId !== snapshot.guildId ||
        inventory.guildSlug !== profile.key
      ) {
        throw new Error("snapshot inventory belongs to a different guild");
      }
      if (snapshot.structureObject !== null) {
        await verifyGuildStructureObjects({
          store,
          guildId: snapshot.guildId,
          snapshotId: snapshot.snapshotId,
          structureObject: snapshot.structureObject,
        });
      }
      await verifyDiscordArchiveSnapshotGraph({
        snapshot,
        guildSlug: inventory.guildSlug,
        store,
        onProgress: (verificationProgress) => {
          progress = { phase: "verify-snapshot", ...verificationProgress };
          activityContext.heartbeat(progress);
        },
      });
      const snapshotKey = `guilds/${profile.guildId}/snapshots/${input.snapshotId}.json`;
      const snapshotObject = await putImmutableObject({
        store,
        key: snapshotKey,
        body: jsonBytes(snapshotDocument),
        contentType: "application/json",
        writtenAt: input.createdAt,
      });
      await publishLatestSnapshotPointer({
        store,
        pointer: {
          schemaVersion: 1,
          guildId: profile.guildId,
          snapshotId: input.snapshotId,
          snapshotKey,
          snapshotSha256: snapshotObject.sha256,
          publishedAt: input.createdAt,
        },
      });
      discordArchiveSnapshotMessages.set(
        { guild: profile.key },
        snapshot.uniqueMessageCount,
      );
      discordArchiveLastSnapshotTimestampSeconds.set(
        { guild: profile.key },
        Date.parse(input.createdAt) / 1000,
      );
      return { snapshot, snapshotKey, snapshotObject };
    },
  );
}

export async function loadDiscordArchiveDailyBaseline(input: {
  guild: GuildKey;
}): Promise<DailyBaseline> {
  const profile = resolveGuildProfile(input.guild);
  const store = createArchiveStore(profile);
  const pointerKey = `guilds/${profile.guildId}/snapshots/latest.json`;
  const pointerBytes = await readRequiredObject({ store, key: pointerKey });
  const { snapshot } = await loadLatestPointerSnapshot({
    store,
    pointerBytes,
    expectedGuildId: profile.guildId,
  });
  const inventory = await readSnapshotInventory({ store, snapshot });
  const states: DailyBaseline["states"] = {};
  for (const object of snapshot.channelManifestObjects) {
    const manifest = await loadStateManifest(store, object.key);
    states[manifest.channelId] = {
      manifestKey: object.key,
      manifestObject: object,
      uniqueMessageCount: manifest.uniqueMessageCount,
      newestMessageId: manifest.newestMessageId,
      lineageDepth: manifest.lineageDepth,
      seedPrefix: manifest.seedPrefix,
    };
  }
  return DailyBaselineSchema.parse({
    inventory,
    inventoryObject: snapshot.inventoryObject,
    states,
  });
}
