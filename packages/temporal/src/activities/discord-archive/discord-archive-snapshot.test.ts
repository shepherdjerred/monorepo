import { S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GuildInventorySchema,
  StoredObjectSchema,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import { FinalizeSnapshotInputSchema } from "#shared/discord-archive/discord-archive-activity-types.ts";
import {
  glitterGuildProfile,
  resolveGuildProfile,
} from "#shared/discord-archive/guild-profiles.ts";
import { createArchiveStore } from "./discord-archive-store.ts";
import {
  publishLatestSnapshotPointer,
  putImmutableObject,
  readVerifiedObject,
} from "./discord-archive-storage.ts";
import type * as DiscordArchiveStorage from "./discord-archive-storage.ts";
import { verifyDiscordArchiveSnapshotGraph } from "./discord-archive-recovery.ts";
import { finalizeDiscordArchiveSnapshot } from "./discord-archive-snapshot.ts";
import { verifyGuildStructureObjects } from "./discord-archive-structure.ts";

const activityMocks = vi.hoisted(() => ({ heartbeat: vi.fn() }));

vi.mock("@temporalio/activity", () => ({
  Context: {
    current: () => ({ heartbeat: activityMocks.heartbeat }),
  },
}));

vi.mock("./discord-archive-store.ts", () => ({
  createArchiveStore: vi.fn(),
}));

vi.mock("./discord-archive-storage.ts", async (importOriginal) => {
  const actual = await importOriginal<typeof DiscordArchiveStorage>();
  return {
    ...actual,
    publishLatestSnapshotPointer: vi.fn(),
    putImmutableObject: vi.fn(),
    readVerifiedObject: vi.fn(),
  };
});

vi.mock("./discord-archive-recovery.ts", () => ({
  verifyDiscordArchiveSnapshotGraph: vi.fn(),
}));

vi.mock("./discord-archive-structure.ts", () => ({
  verifyGuildStructureObjects: vi.fn(),
  restoreStructureMetrics: vi.fn(),
}));

const CREATED_AT = "2026-08-30T12:00:00.000Z";
const SHA256 = "a".repeat(64);

function storedObject(key: string) {
  return StoredObjectSchema.parse({
    key,
    sha256: SHA256,
    receipt: {
      store: "seaweedfs",
      bucket: "corpus",
      key,
      sha256: SHA256,
      etag: "etag",
      writtenAt: CREATED_AT,
    },
  });
}

describe("Discord archive snapshot finalization", () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.clearAllMocks();
  });

  it("uses one store and clears periodic heartbeats after publication", async () => {
    vi.useFakeTimers();
    const store = {
      name: "seaweedfs",
      guild: "glitter-boys",
      bucket: "corpus",
      client: new S3Client({
        region: "us-east-1",
        credentials: { accessKeyId: "test", secretAccessKey: "test" },
      }),
    } as const;
    const inventory = GuildInventorySchema.parse({
      schemaVersion: 1,
      guildId: glitterGuildProfile().guildId,
      guildSlug: "glitter-boys",
      guildName: "Glitter Boys",
      discoveredAt: CREATED_AT,
      denylistedChannelIds: [],
      entries: [],
      sha256: SHA256,
    });
    const inventoryObject = storedObject("inventory.json");
    const manifestObject = storedObject("states/10/top.json");
    const input = FinalizeSnapshotInputSchema.parse({
      snapshotId: "00000000-0000-4000-8000-000000000999",
      guild: "glitter-boys",
      createdAt: CREATED_AT,
      inventoryObject,
      expectedChannelIds: ["10"],
      structureObject: null,
      channelStates: [
        {
          channelId: "10",
          manifestKey: manifestObject.key,
          manifestObject,
          uniqueMessageCount: 1,
        },
      ],
    });

    vi.mocked(createArchiveStore).mockReturnValue(store);
    vi.mocked(readVerifiedObject).mockResolvedValue(
      new TextEncoder().encode(JSON.stringify(inventory)),
    );
    vi.mocked(verifyDiscordArchiveSnapshotGraph).mockImplementation(
      async (verificationInput) => {
        expect(verificationInput.store).toBe(store);
        verificationInput.onProgress?.({
          manifestKey: manifestObject.key,
          verifiedChannels: 1,
          totalChannels: 1,
          lineageStateCount: 2,
        });
        return 1;
      },
    );
    vi.mocked(putImmutableObject).mockImplementation(async (writeInput) => {
      expect(writeInput.store).toBe(store);
      return storedObject(writeInput.key);
    });
    vi.mocked(publishLatestSnapshotPointer).mockImplementation(
      async (publishInput) => {
        expect(publishInput.store).toBe(store);
      },
    );

    const result = await finalizeDiscordArchiveSnapshot(input);

    expect(result.snapshot.uniqueMessageCount).toBe(1);
    expect(createArchiveStore).toHaveBeenCalledTimes(1);
    expect(createArchiveStore).toHaveBeenCalledWith(glitterGuildProfile());
    expect(activityMocks.heartbeat).toHaveBeenCalledWith({
      phase: "verify-snapshot",
      manifestKey: manifestObject.key,
      verifiedChannels: 1,
      totalChannels: 1,
      lineageStateCount: 2,
    });
    const heartbeatCount = activityMocks.heartbeat.mock.calls.length;
    await vi.advanceTimersByTimeAsync(20_000);
    expect(activityMocks.heartbeat).toHaveBeenCalledTimes(heartbeatCount);
    store.client.destroy();
  });
});

describe("Discord archive snapshot structure reference", () => {
  const SNAPSHOT_ID = "00000000-0000-4000-8000-000000000777";

  function arrange(guildKey: "glitter-boys" | "tsmc") {
    const profile = resolveGuildProfile(guildKey);
    const store = {
      name: "seaweedfs",
      guild: guildKey,
      bucket: "corpus",
      client: new S3Client({
        region: "us-east-1",
        credentials: { accessKeyId: "test", secretAccessKey: "test" },
      }),
    } as const;
    const manifestObject = storedObject("states/10/top.json");
    const writes: { key: string; text: string }[] = [];
    vi.mocked(createArchiveStore).mockReturnValue(store);
    vi.mocked(readVerifiedObject).mockResolvedValue(
      new TextEncoder().encode(
        JSON.stringify(
          GuildInventorySchema.parse({
            schemaVersion: 1,
            guildId: profile.guildId,
            guildSlug: guildKey,
            guildName: guildKey,
            discoveredAt: CREATED_AT,
            denylistedChannelIds: [],
            entries: [],
            sha256: SHA256,
          }),
        ),
      ),
    );
    vi.mocked(verifyDiscordArchiveSnapshotGraph).mockResolvedValue(1);
    vi.mocked(putImmutableObject).mockImplementation(async (writeInput) => {
      writes.push({
        key: writeInput.key,
        text: new TextDecoder().decode(writeInput.body),
      });
      return storedObject(writeInput.key);
    });
    vi.mocked(publishLatestSnapshotPointer).mockResolvedValue();
    const input = (structureObject: ReturnType<typeof storedObject> | null) =>
      FinalizeSnapshotInputSchema.parse({
        snapshotId: SNAPSHOT_ID,
        guild: guildKey,
        createdAt: CREATED_AT,
        inventoryObject: storedObject("inventory.json"),
        structureObject,
        expectedChannelIds: ["10"],
        channelStates: [
          {
            channelId: "10",
            manifestKey: manifestObject.key,
            manifestObject,
            uniqueMessageCount: 1,
          },
        ],
      });
    return { store, writes, input, profile };
  }

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("references and verifies the structure manifest in a version 2 snapshot", async () => {
    const { store, writes, input, profile } = arrange("tsmc");
    const structureObject = storedObject(
      `guilds/${profile.guildId}/structure/${SNAPSHOT_ID}/manifest.json`,
    );
    const result = await finalizeDiscordArchiveSnapshot(input(structureObject));

    expect(result.snapshot).toMatchObject({
      schemaVersion: 2,
      structureObject,
    });
    expect(verifyGuildStructureObjects).toHaveBeenCalledWith({
      store,
      guildId: profile.guildId,
      snapshotId: SNAPSHOT_ID,
      structureObject,
    });
    const stored = writes.find((write) => write.key.includes("/snapshots/"));
    expect(JSON.parse(stored?.text ?? "{}")).toMatchObject({
      schemaVersion: 2,
      structureObject: { key: structureObject.key },
    });
    store.client.destroy();
  });

  it("keeps a guild without structure capture on the version 1 document", async () => {
    const { store, writes, input } = arrange("glitter-boys");
    const result = await finalizeDiscordArchiveSnapshot(input(null));

    // Readers see an explicit null; the stored document is unchanged.
    expect(result.snapshot).toMatchObject({
      schemaVersion: 1,
      structureObject: null,
    });
    const stored = writes.find((write) => write.key.includes("/snapshots/"));
    const document: unknown = JSON.parse(stored?.text ?? "{}");
    expect(document).toMatchObject({ schemaVersion: 1 });
    expect(document).not.toHaveProperty("structureObject");
    expect(verifyGuildStructureObjects).not.toHaveBeenCalled();
    store.client.destroy();
  });

  it("refuses a structure-capturing guild without a structure object", async () => {
    const { store, input } = arrange("tsmc");
    await expect(finalizeDiscordArchiveSnapshot(input(null))).rejects.toThrow(
      "captureStructure=true but the snapshot has no",
    );
    store.client.destroy();
  });

  it("refuses a structure object for a guild that does not capture structure", async () => {
    const { store, input } = arrange("glitter-boys");
    await expect(
      finalizeDiscordArchiveSnapshot(input(storedObject("structure.json"))),
    ).rejects.toThrow("captureStructure=false but the snapshot carries a");
    store.client.destroy();
  });
});
