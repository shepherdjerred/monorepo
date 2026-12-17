import { S3Client } from "@aws-sdk/client-s3";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  GuildInventorySchema,
  StoredObjectSchema,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import { FinalizeSnapshotInputSchema } from "#shared/discord-archive/discord-archive-activity-types.ts";
import { glitterGuildProfile } from "#shared/discord-archive/guild-profiles.ts";
import { createArchiveStore } from "./discord-archive-store.ts";
import {
  publishLatestSnapshotPointer,
  putImmutableObject,
  readVerifiedObject,
} from "./discord-archive-storage.ts";
import type * as DiscordArchiveStorage from "./discord-archive-storage.ts";
import { verifyDiscordArchiveSnapshotGraph } from "./discord-archive-recovery.ts";
import { finalizeDiscordArchiveSnapshot } from "./discord-archive-snapshot.ts";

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
