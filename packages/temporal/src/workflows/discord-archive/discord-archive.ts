import { executeChild, proxyActivities, uuid4 } from "@temporalio/workflow";
import type { discordArchiveActivities } from "#activities/discord-archive/discord-archive.ts";
import type { StoredObject } from "#shared/discord-archive/discord-archive-schemas.ts";
import type {
  CapturePageResult,
  ChannelStateResult,
  DailyBaseline,
  InventoryResult,
} from "#shared/discord-archive/discord-archive-activity-types.ts";
import {
  resolveGuildProfile,
  type GuildKey,
} from "#shared/discord-archive/guild-profiles.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  discordArchiveActivityRetry,
  discordArchiveFinalizerActivityOptions,
} from "./discord-archive-activity-options.ts";
import * as archiveFailures from "./discord-archive-failures.ts";
import {
  requireGuild,
  type DiscordArchiveBackfillInput,
  type DiscordArchiveChannelBackfillInput,
  type DiscordArchiveChannelOverlapInput,
  type DiscordArchiveDailyInput,
  type DiscordArchiveInventoryInput,
} from "./discord-archive-inputs.ts";
import { publishStatsIfEnabled } from "./discord-archive-publish-stats.ts";
import {
  planDailyChannels,
  type DailyChannelAction,
} from "./discord-archive-planner.ts";
import {
  largestSnowflake,
  maxSnowflake,
  minSnowflake,
  smallestSnowflake,
  snowflakeImmediatelyBefore,
} from "./discord-archive-snowflake.ts";

const PAGE_LIMIT_SAFETY_CEILING = 100_000;
const OVERLAP_DAYS = 7;
const DAY_MS = 24 * 60 * 60 * 1000;

const {
  inventoryDiscordGuild,
  loadApprovedDiscordInventory,
  validateApprovedDiscordSeed,
  captureDiscordArchiveStructure,
  captureDiscordArchivePage,
  verifyDiscordArchiveChannel,
  applyDiscordArchiveOverlap,
  loadDiscordArchiveDailyBaseline,
} = proxyActivities<typeof discordArchiveActivities>({
  taskQueue: TASK_QUEUES.DISCORD_ARCHIVE,
  startToCloseTimeout: "1 hour",
  retry: discordArchiveActivityRetry,
});

const { finalizeDiscordArchiveSnapshot } = proxyActivities<
  typeof discordArchiveActivities
>({
  ...discordArchiveFinalizerActivityOptions,
  taskQueue: discordArchiveFinalizerActivityOptions.taskQueue,
});

export type DiscordArchiveSnapshotResult = Awaited<
  ReturnType<typeof finalizeDiscordArchiveSnapshot>
>;

type FullTraversalResult = {
  pageManifestKeys: string[];
  oldestMessageId: string | undefined;
  newestMessageId: string | undefined;
  terminalReason: "empty-channel" | "reached-upper-bound";
};

const nowIso = (): string => new Date().toISOString();

/** Structure capture runs before any channel traversal; `null` when disabled. */
async function captureStructureIfEnabled(
  input: Parameters<typeof captureDiscordArchiveStructure>[0],
): Promise<StoredObject | null> {
  if (!resolveGuildProfile(input.guild).captureStructure) {
    return null;
  }
  const { structureObject } = await captureDiscordArchiveStructure(input);
  return structureObject;
}

async function capturePage(input: {
  guild: GuildKey;
  channelId: string;
  direction: "backward" | "forward" | "daily-overlap";
  before?: string;
  after?: string;
}): Promise<CapturePageResult> {
  return await captureDiscordArchivePage({
    requestId: uuid4(),
    guild: input.guild,
    channelId: input.channelId,
    direction: input.direction,
    ...(input.before === undefined ? {} : { before: input.before }),
    ...(input.after === undefined ? {} : { after: input.after }),
  });
}

async function captureFullTraversal(input: {
  guild: GuildKey;
  channelId: string;
  direction: "backward" | "forward";
  initialAfter?: string;
  upperBoundInclusive?: string;
  maxPages: number;
}): Promise<FullTraversalResult> {
  const pageManifestKeys: string[] = [];
  let before: string | undefined;
  let after = input.initialAfter;
  let oldestMessageId: string | undefined;
  let newestMessageId: string | undefined;

  for (let pageIndex = 0; pageIndex < input.maxPages; pageIndex += 1) {
    const page = await capturePage({
      guild: input.guild,
      channelId: input.channelId,
      direction: input.direction,
      ...(before === undefined ? {} : { before }),
      ...(after === undefined ? {} : { after }),
    });
    pageManifestKeys.push(page.manifestKey);
    if (page.page.responseCount === 0) {
      return {
        pageManifestKeys,
        oldestMessageId,
        newestMessageId,
        terminalReason: "empty-channel",
      };
    }

    const pageSmallest = smallestSnowflake(page.messageIds);
    const pageLargest = largestSnowflake(page.messageIds);
    if (pageSmallest === undefined || pageLargest === undefined) {
      throw new Error(
        `non-empty ${input.direction} page had no message IDs for ${input.channelId}`,
      );
    }
    oldestMessageId = minSnowflake(oldestMessageId, pageSmallest);
    newestMessageId = maxSnowflake(newestMessageId, pageLargest);
    if (input.direction === "backward") {
      before = pageSmallest;
      continue;
    }
    if (
      input.upperBoundInclusive !== undefined &&
      BigInt(pageLargest) >= BigInt(input.upperBoundInclusive)
    ) {
      return {
        pageManifestKeys,
        oldestMessageId,
        newestMessageId,
        terminalReason: "reached-upper-bound",
      };
    }
    after = pageLargest;
  }

  const message = `${input.direction} traversal exceeded safety ceiling of ${String(input.maxPages)} pages for ${input.channelId}; refusing to mark it complete`;
  throw archiveFailures.traversalSafetyCeiling(message);
}

export async function runDiscordArchiveChannelBackfill(
  input: DiscordArchiveChannelBackfillInput,
): Promise<ChannelStateResult> {
  const guild = requireGuild(input.guild);
  const backward = await captureFullTraversal({
    guild,
    channelId: input.channelId,
    direction: "backward",
    maxPages: input.maxPages,
  });
  const forward = await captureFullTraversal({
    guild,
    channelId: input.channelId,
    direction: "forward",
    ...(backward.oldestMessageId === undefined
      ? {}
      : {
          initialAfter: snowflakeImmediatelyBefore(backward.oldestMessageId),
        }),
    ...(backward.newestMessageId === undefined
      ? {}
      : { upperBoundInclusive: backward.newestMessageId }),
    maxPages: input.maxPages,
  });
  return await verifyDiscordArchiveChannel({
    guild,
    snapshotId: input.snapshotId,
    channelId: input.channelId,
    verifiedAt: input.verifiedAt,
    backwardPageManifestKeys: backward.pageManifestKeys,
    forwardPageManifestKeys: forward.pageManifestKeys,
    ...(backward.newestMessageId === undefined
      ? {}
      : { forwardUpperBoundMessageId: backward.newestMessageId }),
    ...(input.seedPrefix === undefined ? {} : { seedPrefix: input.seedPrefix }),
    ...(input.retainedBaselineManifestKey === undefined
      ? {}
      : {
          retainedBaselineManifestKey: input.retainedBaselineManifestKey,
        }),
  });
}

async function completeOverlap(
  input: {
    guild: GuildKey;
    snapshotId: string;
    channelId: string;
    verifiedAt: string;
    baselineManifestKey: string;
    baselineNewestMessageId: string | null;
    overlapCutoff: string;
  },
  pageManifestKeys: string[],
  stoppedBecause: "cutoff-reached" | "empty-channel",
): Promise<ChannelStateResult> {
  return await applyDiscordArchiveOverlap({
    guild: input.guild,
    snapshotId: input.snapshotId,
    channelId: input.channelId,
    verifiedAt: input.verifiedAt,
    baselineManifestKey: input.baselineManifestKey,
    baselineNewestMessageId: input.baselineNewestMessageId,
    pageManifestKeys,
    overlapCutoff: input.overlapCutoff,
    stoppedBecause,
  });
}

async function captureOverlapPage(
  input: {
    guild: GuildKey;
    channelId: string;
  },
  before: string | undefined,
): Promise<CapturePageResult> {
  return await capturePage({
    guild: input.guild,
    channelId: input.channelId,
    direction: "daily-overlap",
    ...(before === undefined ? {} : { before }),
  });
}

export async function runDiscordArchiveChannelOverlap(
  input: DiscordArchiveChannelOverlapInput,
): Promise<ChannelStateResult> {
  const pageManifestKeys: string[] = [];
  let before: string | undefined;
  for (let pageIndex = 0; pageIndex < input.maxPages; pageIndex += 1) {
    const page = await captureOverlapPage(input, before);
    pageManifestKeys.push(page.manifestKey);
    if (page.page.responseCount === 0) {
      return await completeOverlap(input, pageManifestKeys, "empty-channel");
    }
    const oldestTimestamp = page.messageTimestamps.toSorted()[0];
    const cursor = smallestSnowflake(page.messageIds);
    if (cursor === undefined) {
      throw new Error(
        `non-empty overlap page had no message IDs for ${input.channelId}`,
      );
    }
    const crossedBaselineBoundary =
      input.baselineNewestMessageId !== null &&
      BigInt(cursor) <= BigInt(input.baselineNewestMessageId);
    if (
      oldestTimestamp !== undefined &&
      crossedBaselineBoundary &&
      oldestTimestamp <= input.overlapCutoff
    ) {
      return await completeOverlap(input, pageManifestKeys, "cutoff-reached");
    }
    before = cursor;
  }
  throw archiveFailures.traversalSafetyCeiling(
    `daily overlap exceeded safety ceiling of ${String(input.maxPages)} pages for ${input.channelId}`,
  );
}

function maxPages(input: number | undefined): number {
  const value = input ?? PAGE_LIMIT_SAFETY_CEILING;
  if (!Number.isInteger(value) || value <= 0) {
    throw archiveFailures.invalidInput(
      "maxPagesPerChannel must be a positive integer",
    );
  }
  return value;
}

export async function runDiscordArchiveInventory(
  input: DiscordArchiveInventoryInput,
): Promise<InventoryResult> {
  return await inventoryDiscordGuild({
    guild: requireGuild(input.guild),
    discoveredAt: nowIso(),
  });
}

export async function runDiscordArchiveBackfill(
  input: DiscordArchiveBackfillInput,
): Promise<DiscordArchiveSnapshotResult> {
  const guild = requireGuild(input.guild);
  const approved = await loadApprovedDiscordInventory({
    guild,
    inventoryKey: input.inventoryKey,
    expectedSha256: input.inventorySha256,
  });
  const snapshotId = uuid4();
  const createdAt = nowIso();
  const states: ChannelStateResult[] = [];
  const entries = approved.inventory.entries.filter(
    (entry) => entry.scopeDecision === "include",
  );
  if (input.seedPrefix !== undefined) {
    await validateApprovedDiscordSeed({
      guild,
      seedPrefix: input.seedPrefix,
      approvedChannelIds: entries.map((entry) => entry.channelId),
    });
  }
  const structureObject = await captureStructureIfEnabled({
    guild,
    snapshotId,
    capturedAt: createdAt,
  });
  for (const entry of entries) {
    states.push(
      await executeChild(runDiscordArchiveChannelBackfill, {
        taskQueue: TASK_QUEUES.WORKFLOWS,
        workflowId: `discord-archive-backfill-${guild}-${snapshotId}-${entry.channelId}`,
        args: [
          {
            guild,
            snapshotId,
            channelId: entry.channelId,
            verifiedAt: createdAt,
            ...(input.seedPrefix === undefined
              ? {}
              : { seedPrefix: input.seedPrefix }),
            maxPages: maxPages(input.maxPagesPerChannel),
          },
        ],
      }),
    );
  }
  return await finalizeDiscordArchiveSnapshot({
    guild,
    snapshotId,
    createdAt,
    inventoryObject: approved.inventoryObject,
    structureObject,
    expectedChannelIds: entries.map((entry) => entry.channelId),
    channelStates: states,
  });
}

async function executeDailyChannelChild(input: {
  guild: GuildKey;
  snapshotId: string;
  channelId: string;
  verifiedAt: string;
  overlapCutoff: string;
  action: DailyChannelAction;
  baselineState: DailyBaseline["states"][string] | undefined;
}): Promise<ChannelStateResult> {
  const { baselineState, overlapCutoff, action, ...channelBase } = input;
  const baseArgs = { ...channelBase, maxPages: PAGE_LIMIT_SAFETY_CEILING };
  if (action === "backfill" || baselineState === undefined) {
    const seed = baselineState?.seedPrefix;
    return await executeChild(runDiscordArchiveChannelBackfill, {
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowId: `discord-archive-backfill-${input.guild}-${input.snapshotId}-${input.channelId}`,
      args: [
        {
          ...baseArgs,
          ...(seed === undefined || seed === null ? {} : { seedPrefix: seed }),
          ...(baselineState === undefined
            ? {}
            : { retainedBaselineManifestKey: baselineState.manifestKey }),
        },
      ],
    });
  }
  return await executeChild(runDiscordArchiveChannelOverlap, {
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowId: `discord-archive-overlap-${input.guild}-${input.snapshotId}-${input.channelId}`,
    args: [
      {
        ...baseArgs,
        baselineManifestKey: baselineState.manifestKey,
        baselineNewestMessageId: baselineState.newestMessageId,
        overlapCutoff,
      },
    ],
  });
}

export async function runDiscordArchiveDaily(
  input: DiscordArchiveDailyInput,
): Promise<DiscordArchiveSnapshotResult> {
  const guild = requireGuild(input.guild);
  const profile = resolveGuildProfile(guild);
  const baseline = await loadDiscordArchiveDailyBaseline({ guild });
  const currentInventory = await inventoryDiscordGuild({
    guild,
    discoveredAt: nowIso(),
    baselineInventory: baseline.inventory,
  });
  if (currentInventory.inventory.guildId !== baseline.inventory.guildId) {
    throw new Error("daily inventory guild does not match baseline guild");
  }

  const snapshotId = uuid4();
  const createdAt = nowIso();
  const overlapCutoff = new Date(
    Date.now() - OVERLAP_DAYS * DAY_MS,
  ).toISOString();
  const states: ChannelStateResult[] = [];
  const currentIncluded = currentInventory.inventory.entries.filter(
    (entry) => entry.scopeDecision === "include",
  );

  for (const entry of currentInventory.inventory.entries) {
    const baselineState = baseline.states[entry.channelId];
    if (
      baselineState !== undefined &&
      entry.scopeDecision === "exclude-no-history-permission"
    ) {
      throw new Error(
        `lost Discord history permission for previously captured channel ${entry.channelId}`,
      );
    }
  }

  const structureObject = await captureStructureIfEnabled({
    guild,
    snapshotId,
    capturedAt: createdAt,
  });

  const plan = planDailyChannels(
    currentIncluded.map((entry) => ({
      channelId: entry.channelId,
      lineageDepth: baseline.states[entry.channelId]?.lineageDepth,
    })),
    profile.fullRefreshBudgetPerRun,
  );

  for (const entry of currentIncluded) {
    const action = plan.actions.get(entry.channelId);
    if (action === undefined) {
      throw new Error(`daily plan omitted channel ${entry.channelId}`);
    }
    states.push(
      await executeDailyChannelChild({
        guild,
        snapshotId,
        channelId: entry.channelId,
        verifiedAt: createdAt,
        overlapCutoff,
        action,
        baselineState: baseline.states[entry.channelId],
      }),
    );
  }

  const currentIds = new Set(currentIncluded.map((entry) => entry.channelId));
  for (const [channelId, baselineState] of Object.entries(baseline.states)) {
    if (!currentIds.has(channelId)) {
      states.push({
        channelId,
        manifestKey: baselineState.manifestKey,
        manifestObject: baselineState.manifestObject,
        uniqueMessageCount: baselineState.uniqueMessageCount,
      });
    }
  }

  const result = await finalizeDiscordArchiveSnapshot({
    guild,
    snapshotId,
    createdAt,
    inventoryObject: currentInventory.inventoryObject,
    structureObject,
    expectedChannelIds: states.map((state) => state.channelId),
    channelStates: states,
  });
  await publishStatsIfEnabled(guild, snapshotId);
  return result;
}
