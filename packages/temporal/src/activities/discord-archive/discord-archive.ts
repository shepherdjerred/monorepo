import { Context } from "@temporalio/activity";
import type { z } from "zod/v4";
import {
  ChannelCompletenessManifestSchema,
  ChannelOverlapManifestSchema,
  GuildInventorySchema,
  PageManifestSchema,
  CURRENT_PROJECTION_SCHEMA_VERSION,
  type CurrentMessage,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import {
  compareSnowflakes,
  mergeCurrentProjection,
  serializeProjection,
  sha256,
} from "#shared/discord-archive/discord-archive-projection.ts";
import {
  discordArchiveMessagesObservedTotal,
  discordArchivePagesTotal,
} from "#observability/metrics-discord-archive.ts";
import { overlapProvenContiguousFrom } from "#shared/discord-archive/discord-archive-deletion.ts";
import {
  resolveGuildProfile,
  type GuildKey,
} from "#shared/discord-archive/guild-profiles.ts";
import {
  ApplyOverlapInputSchema,
  CapturePageInputSchema,
  CapturePageResultSchema,
  InventoryResultSchema,
  VerifyChannelInputSchema,
  type CapturePageInput,
  type CapturePageResult,
  type ChannelStateResult,
  type InventoryResult,
} from "#shared/discord-archive/discord-archive-activity-types.ts";
import { recordInventoryMetrics } from "./discord-archive-inventory-metrics.ts";
import { detectDeletedMessages } from "./discord-archive-deletions.ts";
import { readBaselineProjection } from "./discord-archive-baseline.ts";
import { discoverGuildInventory } from "./discord-archive-discord.ts";
import {
  createArchiveDiscordClient,
  verifyProfileApplication,
} from "./discord-archive-client.ts";
import { readOrCaptureDiscordPage } from "./discord-archive-capture-page.ts";
import {
  jsonBytes,
  readCorpusJson,
  readOverlapTraversal,
  readSeedChannelObservations,
  readTraversal,
  validateSeedForApprovedInventory,
  writeChannelProjection,
} from "./discord-archive-io.ts";
import { assertDiscordPageOrder } from "./discord-archive-page-order.ts";
import {
  finalizeDiscordArchiveSnapshot,
  loadDiscordArchiveDailyBaseline,
} from "./discord-archive-snapshot.ts";
import { createArchiveStore } from "./discord-archive-store.ts";
import {
  putImmutableObject,
  readRequiredObject,
} from "./discord-archive-storage.ts";
import {
  persistProjectionState,
  projectionStateFields,
} from "./discord-archive-state.ts";

async function inventoryDiscordGuild(input: {
  guild: GuildKey;
  discoveredAt: string;
  baselineInventory?: z.input<typeof GuildInventorySchema>;
}): Promise<InventoryResult> {
  const profile = resolveGuildProfile(input.guild);
  const guild = profile.key;
  const store = createArchiveStore(profile);
  const baselineInventory =
    input.baselineInventory === undefined
      ? undefined
      : GuildInventorySchema.parse(input.baselineInventory);
  if (
    baselineInventory !== undefined &&
    baselineInventory.guildId !== profile.guildId
  ) {
    throw new Error(
      `baseline inventory guild ${baselineInventory.guildId} does not match profile ${guild} guild ${profile.guildId}`,
    );
  }
  const inventory = await discoverGuildInventory({
    client: createArchiveDiscordClient(profile, "inventory"),
    profile,
    discoveredAt: input.discoveredAt,
    ...(baselineInventory === undefined ? {} : { baselineInventory }),
  });
  recordInventoryMetrics({ guild, inventory, baselineInventory });
  const inventoryKey = `guilds/${profile.guildId}/inventory/${inventory.sha256}.json`;
  const inventoryObject = await putImmutableObject({
    store,
    key: inventoryKey,
    body: jsonBytes(inventory),
    contentType: "application/json",
    writtenAt: input.discoveredAt,
  });
  return InventoryResultSchema.parse({
    inventory,
    inventoryKey,
    inventoryObject,
  });
}

async function loadApprovedDiscordInventory(input: {
  guild: GuildKey;
  inventoryKey: string;
  expectedSha256: string;
}): Promise<InventoryResult> {
  const profile = resolveGuildProfile(input.guild);
  const store = createArchiveStore(profile);
  const inventory = await readCorpusJson(
    store,
    input.inventoryKey,
    GuildInventorySchema,
  );
  if (
    inventory.guildId !== profile.guildId ||
    inventory.guildSlug !== profile.key
  ) {
    throw new Error(
      `approved inventory ${input.inventoryKey} belongs to ${inventory.guildSlug}/${inventory.guildId}, not profile ${profile.key}`,
    );
  }
  const calculatedChecksum = sha256(
    JSON.stringify({
      schemaVersion: inventory.schemaVersion,
      guildId: inventory.guildId,
      guildSlug: inventory.guildSlug,
      guildName: inventory.guildName,
      discoveredAt: inventory.discoveredAt,
      denylistedChannelIds: inventory.denylistedChannelIds,
      entries: inventory.entries,
    }),
  );
  if (
    inventory.sha256 !== input.expectedSha256 ||
    calculatedChecksum !== input.expectedSha256
  ) {
    throw new Error(
      `inventory approval checksum does not match ${input.inventoryKey}`,
    );
  }
  const bytes = await readRequiredObject({
    store,
    key: input.inventoryKey,
  });
  const inventoryObject = await putImmutableObject({
    store,
    key: input.inventoryKey,
    body: bytes,
    contentType: "application/json",
    writtenAt: inventory.discoveredAt,
  });
  return InventoryResultSchema.parse({
    inventory,
    inventoryKey: input.inventoryKey,
    inventoryObject,
  });
}

async function validateApprovedDiscordSeed(input: {
  guild: GuildKey;
  seedPrefix: string;
  approvedChannelIds: string[];
}): Promise<void> {
  const profile = resolveGuildProfile(input.guild);
  await validateSeedForApprovedInventory({
    store: createArchiveStore(profile),
    seedPrefix: input.seedPrefix,
    guildId: profile.guildId,
    guildSlug: profile.key,
    approvedChannelIds: input.approvedChannelIds,
  });
}

async function captureDiscordArchivePage(
  rawInput: CapturePageInput,
): Promise<CapturePageResult> {
  const input = CapturePageInputSchema.parse(rawInput);
  const profile = resolveGuildProfile(input.guild);
  const store = createArchiveStore(profile);
  const client = createArchiveDiscordClient(profile, "capture-page");
  const page = await readOrCaptureDiscordPage({
    request: input,
    guildId: profile.guildId,
    store,
    client,
    beforeFetch: async () => {
      await verifyProfileApplication(client, profile);
    },
  });
  const rawBody = new TextEncoder().encode(page.rawBody);
  const rawSha256 = sha256(rawBody);
  assertDiscordPageOrder({
    messageIds: page.data.map((message) => message.id),
    direction: input.direction,
    objectKey: `Discord response for ${input.requestId}`,
  });
  const rawObjectKey =
    `guilds/${profile.guildId}/channels/${input.channelId}/raw/` +
    `${input.direction}/${input.requestId}/${rawSha256}.json`;
  await putImmutableObject({
    store,
    key: rawObjectKey,
    body: rawBody,
    contentType: "application/json",
    writtenAt: page.completedAt,
  });

  const manifest = PageManifestSchema.parse({
    schemaVersion: 1,
    requestId: input.requestId,
    guildId: profile.guildId,
    channelId: input.channelId,
    direction: input.direction,
    before: input.before ?? null,
    after: input.after ?? null,
    requestedAt: page.requestedAt,
    completedAt: page.completedAt,
    responseCount: page.data.length,
    firstMessageId: page.data[0]?.id ?? null,
    lastMessageId: page.data.at(-1)?.id ?? null,
    rawObjectKey,
    rawSha256,
    retryCount: page.retryCount,
    rateLimit: page.rateLimit,
  });
  const manifestBody = jsonBytes(manifest);
  const manifestKey =
    `guilds/${profile.guildId}/channels/${input.channelId}/pages/` +
    `${input.direction}/${input.requestId}/${sha256(manifestBody)}.json`;
  const manifestObject = await putImmutableObject({
    store,
    key: manifestKey,
    body: manifestBody,
    contentType: "application/json",
    writtenAt: page.completedAt,
  });
  discordArchivePagesTotal.inc({
    guild: profile.key,
    direction: input.direction,
  });
  discordArchiveMessagesObservedTotal.inc(
    { guild: profile.key, direction: input.direction },
    page.data.length,
  );
  return CapturePageResultSchema.parse({
    manifestKey,
    manifestObject,
    page: manifest,
    messageIds: page.data.map((message) => message.id),
    messageTimestamps: page.data.map((message) => message.timestamp),
  });
}

async function verifyDiscordArchiveChannel(
  rawInput: z.input<typeof VerifyChannelInputSchema>,
): Promise<ChannelStateResult> {
  const input = VerifyChannelInputSchema.parse(rawInput);
  const profile = resolveGuildProfile(input.guild);
  const store = createArchiveStore(profile);
  const backward = await readTraversal({
    store,
    guildId: profile.guildId,
    guildSlug: profile.key,
    channelId: input.channelId,
    direction: "backward",
    pageManifestKeys: input.backwardPageManifestKeys,
  });
  Context.current().heartbeat({
    phase: "verify-forward",
    channelId: input.channelId,
  });
  const backwardIds = backward.messageIds.toSorted(compareSnowflakes);
  const oldestBackwardMessageId = backwardIds[0];
  const newestBackwardMessageId = backwardIds.at(-1);
  if (newestBackwardMessageId !== input.forwardUpperBoundMessageId) {
    throw new Error(
      `frozen forward boundary for ${input.channelId} does not match the backward traversal`,
    );
  }
  if (oldestBackwardMessageId === "0") {
    throw new Error("Discord snowflake cannot be zero");
  }
  const forward = await readTraversal({
    store,
    guildId: profile.guildId,
    guildSlug: profile.key,
    channelId: input.channelId,
    direction: "forward",
    ...(oldestBackwardMessageId === undefined
      ? {}
      : {
          initialAfter: String(BigInt(oldestBackwardMessageId) - 1n),
        }),
    ...(input.forwardUpperBoundMessageId === undefined
      ? {}
      : { upperBoundInclusive: input.forwardUpperBoundMessageId }),
    pageManifestKeys: input.forwardPageManifestKeys,
  });
  const forwardIds = forward.messageIds.toSorted(compareSnowflakes);
  if (JSON.stringify(backwardIds) !== JSON.stringify(forwardIds)) {
    throw new Error(
      `independent traversal mismatch for channel ${input.channelId}: backward=${String(backwardIds.length)} forward=${String(forwardIds.length)}`,
    );
  }

  // Include both traversals' observations: a message edited between the
  // backward and forward reads has a newer payload only on the forward pass,
  // and buildCurrentProjection dedups by message ID and keeps the latest
  // version, so carrying both is safe and avoids publishing a stale version.
  const observations = [
    ...backward.observations,
    ...forward.observations,
    ...(await readSeedChannelObservations({
      store,
      seedPrefix: input.seedPrefix,
      channelId: input.channelId,
    })),
  ];
  let retainedBaseline: CurrentMessage[] = [];
  if (input.retainedBaselineManifestKey !== undefined) {
    const retainedState = await readBaselineProjection({
      store,
      manifestKey: input.retainedBaselineManifestKey,
      guildId: profile.guildId,
      channelId: input.channelId,
    });
    retainedBaseline = retainedState.messages;
  }
  // The complete traversal covers the whole channel, so any stored message it
  // did not return (retained baseline or seed) no longer exists in Discord.
  const projection = detectDeletedMessages(
    profile.key,
    mergeCurrentProjection(retainedBaseline, observations),
    {
      observedMessageIds: new Set(backwardIds),
      provenContiguousFrom: null,
      detectedAt: input.verifiedAt,
      detectedInSnapshotId: input.snapshotId,
    },
  );
  const projectionObject = await writeChannelProjection({
    store,
    guildId: profile.guildId,
    channelId: input.channelId,
    snapshotId: input.snapshotId,
    projectionNdjson: serializeProjection(
      projection,
      CURRENT_PROJECTION_SCHEMA_VERSION,
    ),
    writtenAt: input.verifiedAt,
  });
  const manifest = ChannelCompletenessManifestSchema.parse({
    schemaVersion: CURRENT_PROJECTION_SCHEMA_VERSION,
    snapshotId: input.snapshotId,
    guildId: profile.guildId,
    channelId: input.channelId,
    verifiedAt: input.verifiedAt,
    lineageDepth: 0,
    seedPrefix: input.seedPrefix ?? null,
    retainedBaselineManifestKey: input.retainedBaselineManifestKey ?? null,
    retainedBaselineMessageCount: retainedBaseline.length,
    backwardProof: {
      direction: "backward",
      pageManifestKeys: input.backwardPageManifestKeys,
      terminalPageManifestKey: input.backwardPageManifestKeys.at(-1),
      terminalResponseCount: backward.terminal.responseCount,
      terminalReason: backward.terminalReason,
      upperBoundMessageId: null,
    },
    forwardProof: {
      direction: "forward",
      pageManifestKeys: input.forwardPageManifestKeys,
      terminalPageManifestKey: input.forwardPageManifestKeys.at(-1),
      terminalResponseCount: forward.terminal.responseCount,
      terminalReason: forward.terminalReason,
      upperBoundMessageId: input.forwardUpperBoundMessageId ?? null,
    },
    observationCount: observations.length,
    seedObservationCount:
      observations.length -
      backward.observations.length -
      forward.observations.length,
    duplicateObservationCount:
      retainedBaseline.length + observations.length - projection.length,
    ...projectionStateFields({
      projection,
      projectionObjectKey: projectionObject.key,
    }),
  });
  return await persistProjectionState({
    store,
    identity: { ...input, guildId: profile.guildId },
    manifest,
    projection,
  });
}

async function applyDiscordArchiveOverlap(
  rawInput: z.input<typeof ApplyOverlapInputSchema>,
): Promise<ChannelStateResult> {
  const input = ApplyOverlapInputSchema.parse(rawInput);
  const profile = resolveGuildProfile(input.guild);
  const store = createArchiveStore(profile);
  const { baseline, messages: existing } = await readBaselineProjection({
    store,
    manifestKey: input.baselineManifestKey,
    guildId: profile.guildId,
    channelId: input.channelId,
  });
  if (baseline.newestMessageId !== input.baselineNewestMessageId) {
    throw new Error(
      `baseline newest-message boundary mismatch for ${input.channelId}`,
    );
  }
  const { observations, messageIds, timestamps, terminal } =
    await readOverlapTraversal({
      store,
      guildId: profile.guildId,
      guildSlug: profile.key,
      channelId: input.channelId,
      pageManifestKeys: input.pageManifestKeys,
    });
  if (
    input.stoppedBecause === "empty-channel" &&
    terminal.responseCount !== 0
  ) {
    throw new Error(
      `daily overlap for ${input.channelId} claims an empty terminal page`,
    );
  }
  const oldestObservedMessageId =
    messageIds.toSorted(compareSnowflakes)[0] ?? null;
  const projection = detectDeletedMessages(
    profile.key,
    mergeCurrentProjection(existing, observations),
    {
      observedMessageIds: new Set(messageIds),
      provenContiguousFrom: overlapProvenContiguousFrom({
        stoppedBecause: input.stoppedBecause,
        oldestObservedMessageId,
        channelId: input.channelId,
      }),
      detectedAt: input.verifiedAt,
      detectedInSnapshotId: input.snapshotId,
    },
  );
  const projectionObject = await writeChannelProjection({
    store,
    guildId: profile.guildId,
    channelId: input.channelId,
    snapshotId: input.snapshotId,
    projectionNdjson: serializeProjection(
      projection,
      CURRENT_PROJECTION_SCHEMA_VERSION,
    ),
    writtenAt: input.verifiedAt,
  });
  const manifest = ChannelOverlapManifestSchema.parse({
    schemaVersion: CURRENT_PROJECTION_SCHEMA_VERSION,
    snapshotId: input.snapshotId,
    guildId: profile.guildId,
    channelId: input.channelId,
    verifiedAt: input.verifiedAt,
    lineageDepth: baseline.lineageDepth + 1,
    seedPrefix: baseline.seedPrefix,
    baselineManifestKey: input.baselineManifestKey,
    overlapPageManifestKeys: input.pageManifestKeys,
    overlapCutoff: input.overlapCutoff,
    baselineNewestMessageId: input.baselineNewestMessageId,
    oldestObservedTimestamp: timestamps.toSorted()[0] ?? null,
    oldestObservedMessageId,
    stoppedBecause: input.stoppedBecause,
    observationCount: observations.length,
    ...projectionStateFields({
      projection,
      projectionObjectKey: projectionObject.key,
    }),
  });
  return await persistProjectionState({
    store,
    identity: { ...input, guildId: profile.guildId },
    manifest,
    projection,
  });
}

export const discordArchiveActivities = {
  inventoryDiscordGuild,
  loadApprovedDiscordInventory,
  validateApprovedDiscordSeed,
  captureDiscordArchivePage,
  verifyDiscordArchiveChannel,
  applyDiscordArchiveOverlap,
  finalizeDiscordArchiveSnapshot,
  loadDiscordArchiveDailyBaseline,
};
