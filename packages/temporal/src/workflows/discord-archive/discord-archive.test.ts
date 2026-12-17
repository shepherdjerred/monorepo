import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { ApplicationFailure } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker, type WorkerOptions } from "@temporalio/worker";
import type { z } from "zod/v4";
import {
  ApplyOverlapInputSchema,
  CapturePageInputSchema,
  CapturePageResultSchema,
  FinalizeSnapshotInputSchema,
  VerifyChannelInputSchema,
  type CapturePageInput,
} from "#shared/discord-archive/discord-archive-activity-types.ts";
import {
  GuildInventorySchema,
  GuildSnapshotSchema,
  StoredObjectSchema,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  discordArchiveActivityRetry,
  discordArchiveFinalizerActivityOptions,
} from "./discord-archive-activity-options.ts";
import {
  runDiscordArchiveBackfill,
  runDiscordArchiveChannelBackfill,
  runDiscordArchiveDaily,
  runDiscordArchiveInventory,
} from "./discord-archive.ts";
import {
  glitterGuildProfile,
  resolveGuildProfile,
} from "#shared/discord-archive/guild-profiles.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const GUILD = "glitter-boys";
const GUILD_ID = glitterGuildProfile().guildId;
const CREATED_AT = "2026-07-26T12:00:00.000Z";
const SHA256 = "a".repeat(64);
let testEnvironment: TestWorkflowEnvironment;

describe("Discord archive activity policy", () => {
  it("gives finalization a heartbeat timeout without changing retries", () => {
    expect(discordArchiveFinalizerActivityOptions.heartbeatTimeout).toBe(
      "60 seconds",
    );
    expect(discordArchiveFinalizerActivityOptions.retry).toEqual(
      discordArchiveActivityRetry,
    );
    expect(discordArchiveActivityRetry).toEqual({
      maximumAttempts: 3,
      initialInterval: "10 seconds",
      backoffCoefficient: 2,
      maximumInterval: "2 minutes",
    });
  });
});

beforeAll(async () => {
  testEnvironment = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);

afterAll(async () => {
  await testEnvironment.teardown();
});

function storedObject(key: string) {
  return StoredObjectSchema.parse({
    key,
    sha256: SHA256,
    receipt: {
      store: "seaweedfs",
      bucket: "corpus",
      key,
      sha256: SHA256,
      etag: "seaweed-etag",
      writtenAt: CREATED_AT,
    },
  });
}

function inventory(channelIds: readonly string[]) {
  return GuildInventorySchema.parse({
    schemaVersion: 1,
    guildId: GUILD_ID,
    guildSlug: "glitter-boys",
    guildName: "Glitter Boys",
    discoveredAt: CREATED_AT,
    denylistedChannelIds: [],
    entries: channelIds.map((channelId) => ({
      guildId: GUILD_ID,
      channelId,
      parentId: null,
      name: `channel-${channelId}`,
      type: 0,
      archived: false,
      locked: false,
      scopeDecision: "include",
      discoveredAt: CREATED_AT,
    })),
    sha256: SHA256,
  });
}

function pageResult(
  rawInput: CapturePageInput,
  messageIds: readonly string[],
  timestamps: readonly string[],
) {
  const input = CapturePageInputSchema.parse(rawInput);
  const manifestKey =
    `guilds/${resolveGuildProfile(input.guild).guildId}/channels/${input.channelId}/pages/` +
    `${input.direction}/${input.requestId}.json`;
  return CapturePageResultSchema.parse({
    manifestKey,
    manifestObject: storedObject(manifestKey),
    page: {
      schemaVersion: 1,
      requestId: input.requestId,
      guildId: resolveGuildProfile(input.guild).guildId,
      channelId: input.channelId,
      direction: input.direction,
      before: input.before ?? null,
      after: input.after ?? null,
      requestedAt: CREATED_AT,
      completedAt: CREATED_AT,
      responseCount: messageIds.length,
      firstMessageId: messageIds[0] ?? null,
      lastMessageId: messageIds.at(-1) ?? null,
      rawObjectKey: `${manifestKey}.raw`,
      rawSha256: SHA256,
      retryCount: 0,
      rateLimit: {
        limit: 100,
        remaining: 99,
        resetAfterSeconds: 1,
        bucket: "test",
      },
    },
    messageIds,
    messageTimestamps: timestamps,
  });
}

function finalSnapshot(rawInput: z.input<typeof FinalizeSnapshotInputSchema>) {
  const input = FinalizeSnapshotInputSchema.parse(rawInput);
  const guildId = resolveGuildProfile(input.guild).guildId;
  const snapshotKey = `guilds/${guildId}/snapshots/${input.snapshotId}.json`;
  const channelManifestObjects = input.channelStates.map(
    (state) => state.manifestObject,
  );
  const completeChannelIds = input.channelStates.map(
    (state) => state.channelId,
  );
  const uniqueMessageCount = input.channelStates.reduce(
    (total, state) => total + state.uniqueMessageCount,
    0,
  );
  return {
    snapshot: GuildSnapshotSchema.parse({
      schemaVersion: 1,
      snapshotId: input.snapshotId,
      guildId,
      createdAt: input.createdAt,
      inventoryObject: input.inventoryObject,
      channelManifestObjects,
      expectedChannelIds: input.expectedChannelIds,
      completeChannelIds,
      uniqueMessageCount,
      complete: true,
    }),
    snapshotKey,
    snapshotObject: storedObject(snapshotKey),
  };
}

async function runGlitterWorkflow<T>(
  activities: NonNullable<WorkerOptions["activities"]>,
  execute: () => Promise<T>,
): Promise<T> {
  const workflowWorker = await Worker.create({
    connection: testEnvironment.nativeConnection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle: await workflowBundleFor(
      fileURLToPath(new URL("../index.ts", import.meta.url)),
    ),
  });
  const activityWorker = await Worker.create({
    connection: testEnvironment.nativeConnection,
    taskQueue: TASK_QUEUES.DISCORD_ARCHIVE,
    activities,
  });
  const activityRun = activityWorker.run();
  try {
    return await workflowWorker.runUntil(execute());
  } finally {
    activityWorker.shutdown();
    await activityRun;
  }
}

function verifyChannelInto(
  verified: z.input<typeof VerifyChannelInputSchema>[],
) {
  return async (rawInput: z.input<typeof VerifyChannelInputSchema>) => {
    const input = VerifyChannelInputSchema.parse(rawInput);
    verified.push(input);
    const manifestKey = `states/${input.snapshotId}.json`;
    return {
      channelId: input.channelId,
      manifestKey,
      manifestObject: storedObject(manifestKey),
      uniqueMessageCount: 2,
    };
  };
}

describe("Discord archive workflows", () => {
  it("starts an inventory for the requested guild", async () => {
    const inputs: { guild: string; discoveredAt: string }[] = [];
    const approvedInventory = inventory(["10"]);
    const activities = {
      inventoryDiscordGuild: async (input: {
        guild: string;
        discoveredAt: string;
      }) => {
        inputs.push(input);
        return {
          inventory: approvedInventory,
          inventoryKey: "inventory.json",
          inventoryObject: storedObject("inventory.json"),
        };
      },
    };

    const result = await runGlitterWorkflow(activities, () =>
      testEnvironment.client.workflow.execute(runDiscordArchiveInventory, {
        args: [{ guild: GUILD }],
        taskQueue: TASK_QUEUES.WORKFLOWS,
        workflowId: `discord-archive-inventory-${crypto.randomUUID()}`,
      }),
    );

    expect(result.inventoryKey).toBe("inventory.json");
    expect(inputs.map((input) => input.guild)).toEqual([GUILD]);
  }, 30_000);

  it("rejects an unknown guild as a terminal invalid input", async () => {
    let failure: unknown;
    try {
      await runGlitterWorkflow(
        {
          loadDiscordArchiveDailyBaseline: async () => {
            throw new Error("an unknown guild must fail before any activity");
          },
        },
        () =>
          testEnvironment.client.workflow.execute("runDiscordArchiveDaily", {
            args: [{ guild: "not-a-guild" }],
            taskQueue: TASK_QUEUES.WORKFLOWS,
            workflowId: `discord-archive-unknown-guild-${crypto.randomUUID()}`,
          }),
      );
    } catch (error) {
      failure = error;
    }
    if (!(failure instanceof Error)) {
      throw new TypeError("Expected workflow execution to fail");
    }
    const cause = failure.cause;
    if (!(cause instanceof ApplicationFailure)) {
      throw new TypeError("Expected an ApplicationFailure cause");
    }
    expect(cause.type).toBe("DiscordArchiveInvalidInput");
    expect(cause.nonRetryable).toBe(true);
    expect(cause.message).toBe("unknown Discord archive guild: not-a-guild");
  }, 30_000);

  it("fails a traversal safety ceiling non-retryably", async () => {
    const activities = {
      captureDiscordArchivePage: async (rawInput: CapturePageInput) => {
        const input = CapturePageInputSchema.parse(rawInput);
        return pageResult(input, ["2", "1"], [CREATED_AT, CREATED_AT]);
      },
    };

    let failure: unknown;
    try {
      await runGlitterWorkflow(activities, () =>
        testEnvironment.client.workflow.execute(
          runDiscordArchiveChannelBackfill,
          {
            args: [
              {
                snapshotId: "ceiling-test",
                guild: GUILD,
                channelId: "10",
                verifiedAt: CREATED_AT,
                maxPages: 1,
              },
            ],
            taskQueue: TASK_QUEUES.WORKFLOWS,
            workflowId: `discord-archive-ceiling-${crypto.randomUUID()}`,
          },
        ),
      );
    } catch (error) {
      failure = error;
    }

    if (!(failure instanceof Error)) {
      throw new TypeError("Expected workflow execution to fail");
    }
    const cause = failure.cause;
    if (!(cause instanceof ApplicationFailure)) {
      throw new TypeError(
        "Expected workflow failure to include an ApplicationFailure cause",
      );
    }
    expect(cause.type).toBe("DiscordArchiveTraversalSafetyCeilingExceeded");
    expect(cause.nonRetryable).toBe(true);
    expect(cause.message).toBe(
      "backward traversal exceeded safety ceiling of 1 pages for 10; refusing to mark it complete",
    );
  }, 30_000);

  it("freezes the forward traversal at the backward pass upper bound", async () => {
    const captured: CapturePageInput[] = [];
    const verified: z.input<typeof VerifyChannelInputSchema>[] = [];
    const approvedInventory = inventory(["10"]);
    const activities = {
      loadApprovedDiscordInventory: async () => ({
        inventory: approvedInventory,
        inventoryKey: "inventory.json",
        inventoryObject: storedObject("inventory.json"),
      }),
      captureDiscordArchivePage: async (rawInput: CapturePageInput) => {
        const input = CapturePageInputSchema.parse(rawInput);
        captured.push(input);
        if (input.direction === "backward") {
          return input.before === undefined
            ? pageResult(input, ["2", "1"], [CREATED_AT, CREATED_AT])
            : pageResult(input, [], []);
        }
        if (input.direction === "forward") {
          return input.after === "0"
            ? pageResult(
                input,
                ["1", "2", "3"],
                [CREATED_AT, CREATED_AT, CREATED_AT],
              )
            : pageResult(input, [], []);
        }
        throw new Error(`unexpected direction ${input.direction}`);
      },
      verifyDiscordArchiveChannel: verifyChannelInto(verified),
      finalizeDiscordArchiveSnapshot: finalSnapshot,
    };

    const result = await runGlitterWorkflow(activities, () =>
      testEnvironment.client.workflow.execute(runDiscordArchiveBackfill, {
        args: [
          {
            guild: GUILD,
            inventoryKey: "inventory.json",
            inventorySha256: SHA256,
            maxPagesPerChannel: 10,
          },
        ],
        taskQueue: TASK_QUEUES.WORKFLOWS,
        workflowId: "discord-archive-backfill-test",
      }),
    );

    expect(result.snapshot.uniqueMessageCount).toBe(2);
    expect(captured.map((page) => page.direction)).toEqual([
      "backward",
      "backward",
      "forward",
    ]);
    expect(captured[1]?.before).toBe("1");
    expect(captured[2]?.after).toBe("0");
    expect(verified).toHaveLength(1);
    expect(verified[0]?.backwardPageManifestKeys).toHaveLength(2);
    expect(verified[0]?.forwardPageManifestKeys).toHaveLength(1);
    expect(verified[0]?.forwardUpperBoundMessageId).toBe("2");
  }, 30_000);
});

describe("Discord archive daily overlap workflows", () => {
  it("keeps paging after the time cutoff until it crosses the baseline ID", async () => {
    const overlapInputs: z.input<typeof ApplyOverlapInputSchema>[] = [];
    const captured: CapturePageInput[] = [];
    const baselineInventory = inventory(["10"]);
    const stateObject = storedObject("states/baseline.json");
    const activities = {
      loadDiscordArchiveDailyBaseline: async () => ({
        inventory: baselineInventory,
        inventoryObject: storedObject("inventory-baseline.json"),
        states: {
          "10": {
            manifestKey: stateObject.key,
            manifestObject: stateObject,
            uniqueMessageCount: 3,
            newestMessageId: "100",
            lineageDepth: 1,
            seedPrefix: null,
          },
        },
      }),
      inventoryDiscordGuild: async () => ({
        inventory: baselineInventory,
        inventoryKey: "inventory-current.json",
        inventoryObject: storedObject("inventory-current.json"),
      }),
      captureDiscordArchivePage: async (rawInput: CapturePageInput) => {
        const input = CapturePageInputSchema.parse(rawInput);
        captured.push(input);
        if (input.direction !== "daily-overlap") {
          throw new Error(`unexpected direction ${input.direction}`);
        }
        return input.before === undefined
          ? pageResult(
              input,
              ["300", "200"],
              ["2010-01-02T00:00:00.000Z", "2010-01-01T00:00:00.000Z"],
            )
          : pageResult(
              input,
              ["100", "99"],
              ["2009-12-31T00:00:00.000Z", "2009-12-30T00:00:00.000Z"],
            );
      },
      applyDiscordArchiveOverlap: async (
        rawInput: z.input<typeof ApplyOverlapInputSchema>,
      ) => {
        const input = ApplyOverlapInputSchema.parse(rawInput);
        overlapInputs.push(input);
        const manifestKey = `states/${input.snapshotId}.json`;
        return {
          channelId: input.channelId,
          manifestKey,
          manifestObject: storedObject(manifestKey),
          uniqueMessageCount: 4,
        };
      },
      finalizeDiscordArchiveSnapshot: finalSnapshot,
    };

    const result = await runGlitterWorkflow(activities, () =>
      testEnvironment.client.workflow.execute(runDiscordArchiveDaily, {
        args: [{ guild: GUILD }],
        taskQueue: TASK_QUEUES.WORKFLOWS,
        workflowId: "discord-archive-daily-overlap-test",
      }),
    );

    expect(result.snapshot.uniqueMessageCount).toBe(4);
    expect(captured).toHaveLength(2);
    expect(captured[1]?.before).toBe("200");
    expect(overlapInputs).toHaveLength(1);
    expect(overlapInputs[0]?.baselineNewestMessageId).toBe("100");
    expect(overlapInputs[0]?.pageManifestKeys).toHaveLength(2);
    expect(overlapInputs[0]?.stoppedBecause).toBe("cutoff-reached");
  }, 30_000);

  it("requires an empty page when the baseline has no newest message", async () => {
    const overlapInputs: z.input<typeof ApplyOverlapInputSchema>[] = [];
    const captured: CapturePageInput[] = [];
    const baselineInventory = inventory(["10"]);
    const stateObject = storedObject("states/empty-baseline.json");
    const activities = {
      loadDiscordArchiveDailyBaseline: async () => ({
        inventory: baselineInventory,
        inventoryObject: storedObject("inventory-empty-baseline.json"),
        states: {
          "10": {
            manifestKey: stateObject.key,
            manifestObject: stateObject,
            uniqueMessageCount: 0,
            newestMessageId: null,
            lineageDepth: 1,
            seedPrefix: null,
          },
        },
      }),
      inventoryDiscordGuild: async () => ({
        inventory: baselineInventory,
        inventoryKey: "inventory-current-empty-baseline.json",
        inventoryObject: storedObject("inventory-current-empty-baseline.json"),
      }),
      captureDiscordArchivePage: async (rawInput: CapturePageInput) => {
        const input = CapturePageInputSchema.parse(rawInput);
        captured.push(input);
        if (input.direction !== "daily-overlap") {
          throw new Error(`unexpected direction ${input.direction}`);
        }
        return input.before === undefined
          ? pageResult(
              input,
              ["2", "1"],
              ["2010-01-02T00:00:00.000Z", "2010-01-01T00:00:00.000Z"],
            )
          : pageResult(input, [], []);
      },
      applyDiscordArchiveOverlap: async (
        rawInput: z.input<typeof ApplyOverlapInputSchema>,
      ) => {
        const input = ApplyOverlapInputSchema.parse(rawInput);
        overlapInputs.push(input);
        const manifestKey = `states/${input.snapshotId}.json`;
        return {
          channelId: input.channelId,
          manifestKey,
          manifestObject: storedObject(manifestKey),
          uniqueMessageCount: 2,
        };
      },
      finalizeDiscordArchiveSnapshot: finalSnapshot,
    };

    const result = await runGlitterWorkflow(activities, () =>
      testEnvironment.client.workflow.execute(runDiscordArchiveDaily, {
        args: [{ guild: GUILD }],
        taskQueue: TASK_QUEUES.WORKFLOWS,
        workflowId: "discord-archive-daily-empty-baseline-test",
      }),
    );

    expect(result.snapshot.uniqueMessageCount).toBe(2);
    expect(captured).toHaveLength(2);
    expect(captured[1]?.before).toBe("1");
    expect(overlapInputs).toHaveLength(1);
    expect(overlapInputs[0]?.baselineNewestMessageId).toBeNull();
    expect(overlapInputs[0]?.stoppedBecause).toBe("empty-channel");
  }, 30_000);
});

describe("Discord archive periodic full refresh", () => {
  it("resets a six-overlap lineage with a complete traversal and retains its baseline", async () => {
    const captured: CapturePageInput[] = [];
    const verified: z.input<typeof VerifyChannelInputSchema>[] = [];
    const baselineInventory = inventory(["10"]);
    const stateObject = storedObject("states/deep-baseline.json");
    const activities = {
      loadDiscordArchiveDailyBaseline: async () => ({
        inventory: baselineInventory,
        inventoryObject: storedObject("inventory-deep-baseline.json"),
        states: {
          "10": {
            manifestKey: stateObject.key,
            manifestObject: stateObject,
            uniqueMessageCount: 2,
            newestMessageId: "2",
            lineageDepth: 6,
            seedPrefix: "seed/approved",
          },
        },
      }),
      inventoryDiscordGuild: async () => ({
        inventory: baselineInventory,
        inventoryKey: "inventory-current-deep-baseline.json",
        inventoryObject: storedObject("inventory-current-deep-baseline.json"),
      }),
      captureDiscordArchivePage: async (rawInput: CapturePageInput) => {
        const input = CapturePageInputSchema.parse(rawInput);
        captured.push(input);
        return pageResult(input, [], []);
      },
      verifyDiscordArchiveChannel: verifyChannelInto(verified),
      finalizeDiscordArchiveSnapshot: finalSnapshot,
    };

    await runGlitterWorkflow(activities, () =>
      testEnvironment.client.workflow.execute(runDiscordArchiveDaily, {
        args: [{ guild: GUILD }],
        taskQueue: TASK_QUEUES.WORKFLOWS,
        workflowId: "discord-archive-daily-full-refresh-test",
      }),
    );

    expect(captured.map((page) => page.direction)).toEqual([
      "backward",
      "forward",
    ]);
    expect(verified).toHaveLength(1);
    expect(verified[0]?.seedPrefix).toBe("seed/approved");
    expect(verified[0]?.retainedBaselineManifestKey).toBe(
      "states/deep-baseline.json",
    );
  }, 30_000);
});
