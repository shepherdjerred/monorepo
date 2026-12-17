import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import {
  bundleWorkflowCode,
  Worker,
  type WorkflowBundleOption,
} from "@temporalio/worker";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { z } from "zod/v4";
import { GuildSnapshotSchema } from "#shared/discord-archive/discord-archive-schemas.ts";

/**
 * Runs the real daily workflow against a bundle whose guild-profile module is
 * replaced by a two-guild fixture (see the fixture header). Fake activities
 * record every input, proving that nothing a workflow derives for one guild
 * (activity inputs, snapshot keys, child workflow work, budget) leaks into the
 * other.
 */

const CREATED_AT = "2026-07-26T12:00:00.000Z";
const SHA256 = "b".repeat(64);
const GLITTER = { key: "glitter-boys", guildId: "208425771172102144" } as const;
const SECOND = { key: "second-guild", guildId: "900000000000000001" } as const;

const FIXTURE_PATH = fileURLToPath(
  new URL("../testing/discord-archive-two-guild-profiles.ts", import.meta.url),
);
const REAL_PROFILES_SPECIFIER = "#shared/discord-archive/guild-profiles.ts";
const INDEX_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
  "index.ts",
);

const SnapshotResultSchema = z.object({
  snapshot: GuildSnapshotSchema,
  snapshotKey: z.string(),
});

type Call = {
  activity: string;
  guild: string;
  snapshotId?: string;
  channelId?: string;
  order: number;
};

let callOrder = 0;

let testEnvironment: TestWorkflowEnvironment;

beforeAll(async () => {
  testEnvironment = await TestWorkflowEnvironment.createTimeSkipping();
}, 60_000);

afterAll(async () => {
  await testEnvironment.teardown();
});

function stored(key: string) {
  return {
    key,
    sha256: SHA256,
    receipt: {
      store: "seaweedfs",
      bucket: "test",
      key,
      sha256: SHA256,
      etag: "etag",
      writtenAt: CREATED_AT,
    },
  };
}

function inventoryFor(guild: { key: string; guildId: string }) {
  return {
    schemaVersion: 1,
    guildId: guild.guildId,
    guildSlug: guild.key,
    guildName: guild.key,
    discoveredAt: CREATED_AT,
    denylistedChannelIds: [],
    entries: ["10", "20"].map((channelId) => ({
      guildId: guild.guildId,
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
  };
}

const guildIdByKey: Record<string, string> = {
  [GLITTER.key]: GLITTER.guildId,
  [SECOND.key]: SECOND.guildId,
};

function guildIdFor(guild: string): string {
  const guildId = guildIdByKey[guild];
  if (guildId === undefined) throw new Error(`unexpected guild ${guild}`);
  return guildId;
}

function fakeActivities(calls: Call[]) {
  const record = (
    activity: string,
    input: { guild: string; snapshotId?: string },
    channelId?: string,
  ) => {
    calls.push({
      activity,
      guild: input.guild,
      ...(input.snapshotId === undefined
        ? {}
        : { snapshotId: input.snapshotId }),
      ...(channelId === undefined ? {} : { channelId }),
      order: (callOrder += 1),
    });
  };
  return {
    loadDiscordArchiveDailyBaseline: (input: { guild: string }) => {
      record("loadDiscordArchiveDailyBaseline", input);
      const guild = { key: input.guild, guildId: guildIdFor(input.guild) };
      const state = (channelId: string, lineageDepth: number) => ({
        manifestKey: `guilds/${guild.guildId}/states/${channelId}.json`,
        manifestObject: stored(
          `guilds/${guild.guildId}/states/${channelId}.json`,
        ),
        uniqueMessageCount: 1,
        newestMessageId: "5",
        lineageDepth,
        seedPrefix: null,
      });
      return Promise.resolve({
        inventory: inventoryFor(guild),
        inventoryObject: stored(`guilds/${guild.guildId}/inventory.json`),
        states: { "10": state("10", 6), "20": state("20", 7) },
      });
    },
    inventoryDiscordGuild: (input: { guild: string }) => {
      record("inventoryDiscordGuild", input);
      const guild = { key: input.guild, guildId: guildIdFor(input.guild) };
      return Promise.resolve({
        inventory: inventoryFor(guild),
        inventoryKey: `guilds/${guild.guildId}/inventory-current.json`,
        inventoryObject: stored(
          `guilds/${guild.guildId}/inventory-current.json`,
        ),
      });
    },
    captureDiscordArchiveStructure: (input: {
      guild: string;
      snapshotId: string;
      capturedAt: string;
    }) => {
      record("captureDiscordArchiveStructure", input);
      const key = `guilds/${guildIdFor(input.guild)}/structure/${input.snapshotId}/manifest.json`;
      return Promise.resolve({
        structureObject: stored(key),
        counts: { members: 3, roles: 2, channels: 2, emojis: 0, stickers: 0 },
      });
    },
    captureDiscordArchivePage: (input: {
      guild: string;
      channelId: string;
      requestId: string;
      direction: string;
      before?: string;
      after?: string;
    }) => {
      record("captureDiscordArchivePage", input, input.channelId);
      const guildId = guildIdFor(input.guild);
      const manifestKey = `guilds/${guildId}/channels/${input.channelId}/pages/${input.direction}/${input.requestId}.json`;
      return Promise.resolve({
        manifestKey,
        manifestObject: stored(manifestKey),
        page: {
          schemaVersion: 1,
          requestId: input.requestId,
          guildId,
          channelId: input.channelId,
          direction: input.direction,
          before: input.before ?? null,
          after: input.after ?? null,
          requestedAt: CREATED_AT,
          completedAt: CREATED_AT,
          responseCount: 0,
          firstMessageId: null,
          lastMessageId: null,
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
        messageIds: [],
        messageTimestamps: [],
      });
    },
    verifyDiscordArchiveChannel: (input: {
      guild: string;
      channelId: string;
      snapshotId: string;
    }) => {
      record("verifyDiscordArchiveChannel", input, input.channelId);
      const key = `guilds/${guildIdFor(input.guild)}/states/${input.snapshotId}-${input.channelId}.json`;
      return Promise.resolve({
        channelId: input.channelId,
        manifestKey: key,
        manifestObject: stored(key),
        uniqueMessageCount: 1,
      });
    },
    applyDiscordArchiveOverlap: (input: {
      guild: string;
      channelId: string;
      snapshotId: string;
    }) => {
      record("applyDiscordArchiveOverlap", input, input.channelId);
      const key = `guilds/${guildIdFor(input.guild)}/states/${input.snapshotId}-${input.channelId}.json`;
      return Promise.resolve({
        channelId: input.channelId,
        manifestKey: key,
        manifestObject: stored(key),
        uniqueMessageCount: 1,
      });
    },
    publishDiscordArchiveStats: (input: {
      guild: string;
      snapshotId: string;
    }) => {
      record("publishDiscordArchiveStats", input);
      return Promise.resolve({
        guild: input.guild,
        snapshotId: input.snapshotId,
        startDay: "2026-07-26",
        endDay: "2026-07-26",
        statsChunks: 1,
        memberChunks: 1,
        members: 3,
        channelRows: 0,
        authorRows: 0,
        unnamedChannelIds: [],
      });
    },
    finalizeDiscordArchiveSnapshot: (input: {
      guild: string;
      snapshotId: string;
      inventoryObject: unknown;
      structureObject: unknown;
      expectedChannelIds: string[];
      channelStates: {
        channelId: string;
        manifestObject: unknown;
        uniqueMessageCount: number;
      }[];
    }) => {
      record("finalizeDiscordArchiveSnapshot", input);
      const guildId = guildIdFor(input.guild);
      const snapshotKey = `guilds/${guildId}/snapshots/${input.snapshotId}.json`;
      return Promise.resolve({
        snapshot: {
          ...(input.structureObject === null
            ? { schemaVersion: 1 }
            : { schemaVersion: 2, structureObject: input.structureObject }),
          snapshotId: input.snapshotId,
          guildId,
          createdAt: CREATED_AT,
          inventoryObject: input.inventoryObject,
          channelManifestObjects: input.channelStates.map(
            (state) => state.manifestObject,
          ),
          expectedChannelIds: input.expectedChannelIds,
          completeChannelIds: input.channelStates.map(
            (state) => state.channelId,
          ),
          uniqueMessageCount: input.channelStates.length,
          complete: true,
        },
        snapshotKey,
        snapshotObject: stored(snapshotKey),
      });
    },
  };
}

let bundlePromise: Promise<WorkflowBundleOption> | undefined;

/** One webpack bundle with the fixture profiles, shared by every run. */
function twoGuildBundle(): Promise<WorkflowBundleOption> {
  bundlePromise ??= (async () => {
    return await bundleWorkflowCode({
      workflowsPath: INDEX_PATH,
      webpackConfigHook: (config) => {
        // Temporal registers its own object-form aliases (with `$` exact
        // match keys); keep the object form so they stay intact.
        const alias = config.resolve?.alias;
        return {
          ...config,
          resolve: {
            ...config.resolve,
            alias: Array.isArray(alias)
              ? [
                  ...alias,
                  { name: REAL_PROFILES_SPECIFIER, alias: FIXTURE_PATH },
                ]
              : { ...alias, [REAL_PROFILES_SPECIFIER]: FIXTURE_PATH },
          },
        };
      },
    });
  })();
  return bundlePromise;
}

async function runWorkflow(
  workflowType: string,
  input: { guild: string; snapshotId?: string },
  calls: Call[],
): Promise<unknown> {
  const workflowBundle = await twoGuildBundle();
  const workflowWorker = await Worker.create({
    connection: testEnvironment.nativeConnection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowBundle,
  });
  const activityWorker = await Worker.create({
    connection: testEnvironment.nativeConnection,
    taskQueue: TASK_QUEUES.DISCORD_ARCHIVE,
    activities: fakeActivities(calls),
  });
  const activityRun = activityWorker.run();
  try {
    // Started by name: the real GuildKey type only knows the committed
    // profiles, while the bundled fixture knows both.
    return await workflowWorker.runUntil(
      testEnvironment.client.workflow.execute(workflowType, {
        args: [input],
        taskQueue: TASK_QUEUES.WORKFLOWS,
        workflowId: `discord-archive-two-guilds-${input.guild}-${crypto.randomUUID()}`,
      }),
    );
  } finally {
    activityWorker.shutdown();
    await activityRun;
  }
}

async function runDaily(guild: string, calls: Call[]) {
  return SnapshotResultSchema.parse(
    await runWorkflow("runDiscordArchiveDaily", { guild }, calls),
  );
}

function channelsFor(calls: readonly Call[], activity: string): string[] {
  return calls
    .filter((call) => call.activity === activity)
    .map((call) => call.channelId ?? "")
    .toSorted();
}

describe("Discord archive daily workflow with two guild profiles", () => {
  it("keeps each guild's activity inputs, snapshot keys and refresh budget separate", async () => {
    const glitterCalls: Call[] = [];
    const secondCalls: Call[] = [];

    const glitter = await runDaily(GLITTER.key, glitterCalls);
    const second = await runDaily(SECOND.key, secondCalls);

    // Every activity input carries only the guild the run was started for.
    expect(new Set(glitterCalls.map((call) => call.guild))).toEqual(
      new Set([GLITTER.key]),
    );
    expect(new Set(secondCalls.map((call) => call.guild))).toEqual(
      new Set([SECOND.key]),
    );

    // Snapshot identity and keys are scoped to the guild.
    expect(glitter.snapshot.guildId).toBe(GLITTER.guildId);
    expect(glitter.snapshotKey.startsWith(`guilds/${GLITTER.guildId}/`)).toBe(
      true,
    );
    expect(second.snapshot.guildId).toBe(SECOND.guildId);
    expect(second.snapshotKey.startsWith(`guilds/${SECOND.guildId}/`)).toBe(
      true,
    );
    expect(second.snapshotKey).not.toBe(glitter.snapshotKey);

    // Glitter's large budget refreshes both due channels; the second guild's
    // budget of one refreshes the deepest lineage (20) and defers 10.
    expect(channelsFor(glitterCalls, "verifyDiscordArchiveChannel")).toEqual([
      "10",
      "20",
    ]);
    expect(channelsFor(glitterCalls, "applyDiscordArchiveOverlap")).toEqual([]);
    expect(channelsFor(secondCalls, "verifyDiscordArchiveChannel")).toEqual([
      "20",
    ]);
    expect(channelsFor(secondCalls, "applyDiscordArchiveOverlap")).toEqual([
      "10",
    ]);
  }, 120_000);

  it("captures structure before any channel only for the guild that enables it", async () => {
    const glitterCalls: Call[] = [];
    const secondCalls: Call[] = [];

    const glitter = await runDaily(GLITTER.key, glitterCalls);
    const second = await runDaily(SECOND.key, secondCalls);

    // Glitter does not capture structure: no activity, an explicit null, v1.
    expect(
      glitterCalls.some(
        (call) => call.activity === "captureDiscordArchiveStructure",
      ),
    ).toBe(false);
    expect(glitter.snapshot).toMatchObject({
      schemaVersion: 1,
      structureObject: null,
    });

    // The structure-capturing guild runs it once, after inventory and before
    // every channel traversal, and the snapshot references its manifest.
    const structureCalls = secondCalls.filter(
      (call) => call.activity === "captureDiscordArchiveStructure",
    );
    expect(structureCalls).toHaveLength(1);
    const structureOrder = structureCalls[0]?.order ?? Number.NaN;
    const inventoryOrder =
      secondCalls.find((call) => call.activity === "inventoryDiscordGuild")
        ?.order ?? Number.NaN;
    expect(inventoryOrder).toBeLessThan(structureOrder);
    for (const call of secondCalls) {
      if (call.channelId !== undefined) {
        expect(call.order).toBeGreaterThan(structureOrder);
      }
    }
    expect(second.snapshot.schemaVersion).toBe(2);
    expect(second.snapshot.structureObject?.key).toBe(
      `guilds/${SECOND.guildId}/structure/${second.snapshot.snapshotId}/manifest.json`,
    );
  }, 120_000);

  it("publishes stats once, after finalize, only for the guild that enables analytics", async () => {
    const glitterCalls: Call[] = [];
    const secondCalls: Call[] = [];

    const glitter = await runDaily(GLITTER.key, glitterCalls);
    const second = await runDaily(SECOND.key, secondCalls);

    // Glitter does not publish analytics: its command sequence ends at finalize.
    expect(glitterCalls.at(-1)?.activity).toBe(
      "finalizeDiscordArchiveSnapshot",
    );
    expect(
      glitterCalls.some(
        (call) => call.activity === "publishDiscordArchiveStats",
      ),
    ).toBe(false);
    expect(glitter.snapshot.snapshotId).toBeDefined();

    const publishCalls = secondCalls.filter(
      (call) => call.activity === "publishDiscordArchiveStats",
    );
    expect(publishCalls).toHaveLength(1);
    expect(publishCalls[0]).toMatchObject({
      guild: SECOND.key,
      snapshotId: second.snapshot.snapshotId,
    });
    const finalizeOrder =
      secondCalls.find(
        (call) => call.activity === "finalizeDiscordArchiveSnapshot",
      )?.order ?? Number.NaN;
    expect(publishCalls[0]?.order).toBeGreaterThan(finalizeOrder);
    expect(secondCalls.at(-1)?.activity).toBe("publishDiscordArchiveStats");
  }, 120_000);

  it("republishes a finalized snapshot's stats on operator request", async () => {
    const calls: Call[] = [];
    const snapshotId = "00000000-0000-4000-8000-000000000042";

    const result = await runWorkflow(
      "runDiscordArchivePublishStats",
      { guild: SECOND.key, snapshotId },
      calls,
    );

    expect(calls.map((call) => call.activity)).toEqual([
      "publishDiscordArchiveStats",
    ]);
    expect(calls[0]).toMatchObject({ guild: SECOND.key, snapshotId });
    expect(result).toMatchObject({ guild: SECOND.key, snapshotId });
  }, 120_000);
});
