import type {
  ChannelStateManifest,
  CurrentMessage,
  GuildSnapshot,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import {
  markDeletedMessages,
  overlapProvenContiguousFrom,
} from "#shared/discord-archive/discord-archive-deletion.ts";
import {
  compareSnowflakes,
  mergeCurrentProjection,
  parseProjectionNdjson,
  projectionChecksum,
} from "#shared/discord-archive/discord-archive-projection.ts";
import {
  loadStateManifest,
  readOverlapTraversal,
  readSeedChannelObservations,
  readTraversal,
} from "./discord-archive-io.ts";
import {
  resolveGuildProfile,
  type GuildKey,
} from "#shared/discord-archive/guild-profiles.ts";
import {
  createArchiveStore,
  type CorpusStore,
} from "./discord-archive-store.ts";
import {
  loadLatestPointerSnapshot,
  readRequiredObject,
  readSnapshotInventory,
  readVerifiedObject,
} from "./discord-archive-storage.ts";
import { verifyGuildStructureObjects } from "./discord-archive-structure.ts";
import type { GuildStructureManifest } from "#shared/discord-archive/discord-archive-structure.ts";

type RebuildContext = {
  guildSlug: string;
  store: CorpusStore;
  cache: Map<string, CurrentMessage[]>;
  active: Set<string>;
};

export type DiscordArchiveVerificationProgress = {
  manifestKey: string;
  verifiedChannels: number;
  totalChannels: number;
  lineageStateCount: number;
};

function immediatelyBefore(messageId: string): string {
  const value = BigInt(messageId);
  if (value === 0n) {
    throw new Error("Discord snowflake cannot be zero");
  }
  return String(value - 1n);
}

function assertProjectionMatchesManifest(
  manifest: ChannelStateManifest,
  projection: readonly CurrentMessage[],
): void {
  const oldestMessageId = projection[0]?.messageId ?? null;
  const newestMessageId = projection.at(-1)?.messageId ?? null;
  if (
    projection.length !== manifest.uniqueMessageCount ||
    oldestMessageId !== manifest.oldestMessageId ||
    newestMessageId !== manifest.newestMessageId ||
    projectionChecksum(projection, manifest.schemaVersion) !==
      manifest.projectionSha256
  ) {
    throw new Error(
      `rebuilt projection does not match state ${manifest.snapshotId}:${manifest.channelId}`,
    );
  }
}

async function readRetainedBaselineProjection(input: {
  store: CorpusStore;
  manifestKey: string;
  guildId: string;
  channelId: string;
}): Promise<CurrentMessage[]> {
  const manifest = await loadStateManifest(input.store, input.manifestKey);
  if (
    manifest.guildId !== input.guildId ||
    manifest.channelId !== input.channelId
  ) {
    throw new Error(
      `recovery retained baseline identity mismatch for ${input.channelId}`,
    );
  }
  const bytes = await readVerifiedObject({
    store: input.store,
    key: manifest.projectionObjectKey,
    expectedSha256: manifest.projectionSha256,
  });
  const projection = parseProjectionNdjson(bytes, manifest.schemaVersion);
  assertProjectionMatchesManifest(manifest, projection);
  return projection;
}

async function rebuildCompleteState(
  manifest: Extract<ChannelStateManifest, { backwardProof: unknown }>,
  context: RebuildContext,
): Promise<CurrentMessage[]> {
  const backward = await readTraversal({
    store: context.store,
    guildId: manifest.guildId,
    guildSlug: context.guildSlug,
    channelId: manifest.channelId,
    direction: "backward",
    pageManifestKeys: manifest.backwardProof.pageManifestKeys,
  });
  const oldestMessageId = backward.messageIds.toSorted(compareSnowflakes)[0];
  const forward = await readTraversal({
    store: context.store,
    guildId: manifest.guildId,
    guildSlug: context.guildSlug,
    channelId: manifest.channelId,
    direction: "forward",
    ...(oldestMessageId === undefined
      ? {}
      : { initialAfter: immediatelyBefore(oldestMessageId) }),
    ...(manifest.forwardProof.upperBoundMessageId === null
      ? {}
      : {
          upperBoundInclusive: manifest.forwardProof.upperBoundMessageId,
        }),
    pageManifestKeys: manifest.forwardProof.pageManifestKeys,
  });
  const backwardIds = backward.messageIds.toSorted(compareSnowflakes);
  const forwardIds = forward.messageIds.toSorted(compareSnowflakes);
  const newestBackwardId = backwardIds.at(-1) ?? null;
  if (newestBackwardId !== manifest.forwardProof.upperBoundMessageId) {
    throw new Error(
      `recovery frozen forward boundary differs for ${manifest.channelId}`,
    );
  }
  if (
    backward.terminalReason !== manifest.backwardProof.terminalReason ||
    backward.terminal.responseCount !==
      manifest.backwardProof.terminalResponseCount ||
    forward.terminalReason !== manifest.forwardProof.terminalReason ||
    forward.terminal.responseCount !==
      manifest.forwardProof.terminalResponseCount
  ) {
    throw new Error(
      `recovery traversal terminal proof differs for ${manifest.channelId}`,
    );
  }
  if (JSON.stringify(backwardIds) !== JSON.stringify(forwardIds)) {
    throw new Error(
      `recovery traversal mismatch for channel ${manifest.channelId}`,
    );
  }
  const seed = await readSeedChannelObservations({
    store: context.store,
    seedPrefix: manifest.seedPrefix ?? undefined,
    channelId: manifest.channelId,
  });
  if (seed.length !== manifest.seedObservationCount) {
    throw new Error(
      `recovery seed count mismatch for channel ${manifest.channelId}`,
    );
  }
  // Rebuild from both traversals plus the seed, matching the verify activity's
  // projection inputs (see glitter-corpus.ts). The forward pass carries any
  // edit observed between the two reads, so recovery must ingest it too or the
  // reconstructed observation/duplicate counts would diverge from the manifest.
  const observations = [
    ...backward.observations,
    ...forward.observations,
    ...seed,
  ];
  const retainedBaseline =
    manifest.retainedBaselineManifestKey === null
      ? []
      : await readRetainedBaselineProjection({
          store: context.store,
          manifestKey: manifest.retainedBaselineManifestKey,
          guildId: manifest.guildId,
          channelId: manifest.channelId,
        });
  if (retainedBaseline.length !== manifest.retainedBaselineMessageCount) {
    throw new Error(
      `recovery retained baseline count mismatch for channel ${manifest.channelId}`,
    );
  }
  const merged = mergeCurrentProjection(retainedBaseline, observations);
  // Legacy v1 states predate deletion tombstones and were stored without them.
  const projection =
    manifest.schemaVersion === 1
      ? merged
      : markDeletedMessages(merged, {
          observedMessageIds: new Set(backwardIds),
          provenContiguousFrom: null,
          detectedAt: manifest.verifiedAt,
          detectedInSnapshotId: manifest.snapshotId,
        }).projection;
  if (
    observations.length !== manifest.observationCount ||
    retainedBaseline.length + observations.length - projection.length !==
      manifest.duplicateObservationCount
  ) {
    throw new Error(
      `recovery observation reconciliation failed for ${manifest.channelId}`,
    );
  }
  return projection;
}

export async function verifyDiscordArchiveSnapshotGraph(input: {
  snapshot: GuildSnapshot;
  guildSlug: string;
  store: CorpusStore;
  onProgress?: (progress: DiscordArchiveVerificationProgress) => void;
}): Promise<number> {
  let uniqueMessageCount = 0;
  for (const [
    index,
    manifestObject,
  ] of input.snapshot.channelManifestObjects.entries()) {
    await readVerifiedObject({
      store: input.store,
      key: manifestObject.key,
      expectedSha256: manifestObject.sha256,
    });
    const context: RebuildContext = {
      guildSlug: input.guildSlug,
      store: input.store,
      cache: new Map(),
      active: new Set(),
    };
    const projection = await rebuildState(manifestObject.key, context);
    uniqueMessageCount += projection.length;
    input.onProgress?.({
      manifestKey: manifestObject.key,
      verifiedChannels: index + 1,
      totalChannels: input.snapshot.channelManifestObjects.length,
      lineageStateCount: context.cache.size,
    });
  }
  if (uniqueMessageCount !== input.snapshot.uniqueMessageCount) {
    throw new Error(
      `rebuilt snapshot count ${String(uniqueMessageCount)} does not match ${String(input.snapshot.uniqueMessageCount)}`,
    );
  }
  return uniqueMessageCount;
}

async function rebuildOverlapState(
  manifest: Extract<ChannelStateManifest, { baselineManifestKey: unknown }>,
  context: RebuildContext,
): Promise<CurrentMessage[]> {
  const baseline = await rebuildState(manifest.baselineManifestKey, context);
  const { observations, messageIds, timestamps, terminal } =
    await readOverlapTraversal({
      store: context.store,
      guildId: manifest.guildId,
      guildSlug: context.guildSlug,
      channelId: manifest.channelId,
      pageManifestKeys: manifest.overlapPageManifestKeys,
    });
  if (
    manifest.stoppedBecause === "empty-channel" &&
    terminal.responseCount !== 0
  ) {
    throw new Error(
      `recovery overlap lacks an empty terminal page for ${manifest.channelId}`,
    );
  }
  const oldestObservedMessageId =
    messageIds.toSorted(compareSnowflakes)[0] ?? null;
  const oldestObservedTimestamp = timestamps.toSorted()[0] ?? null;
  if (
    oldestObservedMessageId !== manifest.oldestObservedMessageId ||
    oldestObservedTimestamp !== manifest.oldestObservedTimestamp
  ) {
    throw new Error(
      `recovery overlap boundaries differ for ${manifest.channelId}`,
    );
  }
  if (observations.length !== manifest.observationCount) {
    throw new Error(
      `recovery overlap observation count differs for ${manifest.channelId}`,
    );
  }
  const merged = mergeCurrentProjection(baseline, observations);
  // Legacy v1 states predate deletion tombstones and were stored without them.
  return manifest.schemaVersion === 1
    ? merged
    : markDeletedMessages(merged, {
        observedMessageIds: new Set(messageIds),
        provenContiguousFrom: overlapProvenContiguousFrom({
          stoppedBecause: manifest.stoppedBecause,
          oldestObservedMessageId,
          channelId: manifest.channelId,
        }),
        detectedAt: manifest.verifiedAt,
        detectedInSnapshotId: manifest.snapshotId,
      }).projection;
}

async function rebuildState(
  manifestKey: string,
  context: RebuildContext,
): Promise<CurrentMessage[]> {
  const cached = context.cache.get(manifestKey);
  if (cached !== undefined) {
    return cached;
  }
  if (context.active.has(manifestKey)) {
    throw new Error(`cycle in corpus state chain at ${manifestKey}`);
  }
  context.active.add(manifestKey);
  const manifest = await loadStateManifest(context.store, manifestKey);
  const projection =
    "backwardProof" in manifest
      ? await rebuildCompleteState(manifest, context)
      : await rebuildOverlapState(manifest, context);
  assertProjectionMatchesManifest(manifest, projection);
  await readVerifiedObject({
    store: context.store,
    key: manifest.projectionObjectKey,
    expectedSha256: manifest.projectionSha256,
  });
  context.active.delete(manifestKey);
  context.cache.set(manifestKey, projection);
  return projection;
}

export async function verifyLatestDiscordArchiveSnapshot(
  guild: GuildKey,
): Promise<{
  guildId: string;
  snapshotId: string;
  channelCount: number;
  uniqueMessageCount: number;
  snapshotSha256: string;
  structureCounts: GuildStructureManifest["counts"] | null;
}> {
  const profile = resolveGuildProfile(guild);
  const guildId = profile.guildId;
  const store = createArchiveStore(profile);
  const pointerKey = `guilds/${guildId}/snapshots/latest.json`;
  const pointerBytes = await readRequiredObject({ store, key: pointerKey });
  const { pointer, snapshot } = await loadLatestPointerSnapshot({
    store,
    pointerBytes,
    expectedGuildId: guildId,
  });
  const inventory = await readSnapshotInventory({ store, snapshot });
  const uniqueMessageCount = await verifyDiscordArchiveSnapshotGraph({
    snapshot,
    guildSlug: inventory.guildSlug,
    store,
  });
  const structure =
    snapshot.structureObject === null
      ? null
      : await verifyGuildStructureObjects({
          store,
          guildId,
          snapshotId: snapshot.snapshotId,
          structureObject: snapshot.structureObject,
        });
  return {
    guildId,
    snapshotId: snapshot.snapshotId,
    channelCount: snapshot.completeChannelIds.length,
    uniqueMessageCount,
    structureCounts: structure?.counts ?? null,
    snapshotSha256: pointer.snapshotSha256,
  };
}
