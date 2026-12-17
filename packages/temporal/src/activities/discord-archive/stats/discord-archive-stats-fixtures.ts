import type { z } from "zod/v4";
import {
  ChannelCompletenessManifestSchema,
  CURRENT_PROJECTION_SCHEMA_VERSION,
  CurrentMessageSchema,
  GuildInventorySchema,
  type CurrentMessage,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import {
  projectionChecksum,
  serializeProjection,
  sha256,
} from "#shared/discord-archive/discord-archive-projection.ts";
import { freshCompletenessFields } from "#shared/discord-archive/testing/discord-archive-fixtures.ts";
import type { DiscordRestResponse } from "#shared/discord-archive/discord-rest-client.ts";
import { resolveGuildProfile } from "#shared/discord-archive/guild-profiles.ts";
import {
  jsonBytes,
  writeChannelProjection,
  writeChannelState,
} from "#activities/discord-archive/discord-archive-io.ts";
import type { CorpusStore } from "#activities/discord-archive/discord-archive-store.ts";
import { putImmutableObject } from "#activities/discord-archive/discord-archive-storage.ts";
import { captureGuildStructure } from "#activities/discord-archive/discord-archive-structure.ts";

export const TSMC = resolveGuildProfile("tsmc");

export type TestMessage = {
  id: string;
  authorId: string;
  timestamp: string;
  deletedAt?: string;
};

export type TestChannel = {
  id: string;
  name: string;
  parentId?: string;
  /**
   * Where the channel is named: `structure` (inventory and channels.json),
   * `inventory-only` (like a thread) or `unlisted` (like a deleted channel).
   */
  visibility?: "structure" | "inventory-only" | "unlisted";
  messages: TestMessage[];
};

export type TestMember = {
  id: string;
  username: string;
  joinedAt: string;
  roles?: string[];
  bot?: boolean;
  globalName?: string;
};

export type TestSnapshot = {
  snapshotId: string;
  createdAt: string;
  approximateMemberCount?: number;
  channels: TestChannel[];
  members: TestMember[];
};

function currentMessage(
  channelId: string,
  snapshotId: string,
  message: TestMessage,
): CurrentMessage {
  return CurrentMessageSchema.parse({
    schemaVersion: 2,
    source: "discord-rest",
    selectedObservationKey: `raw/${channelId}/${message.id}`,
    selectedObservedAt: message.timestamp,
    guildId: TSMC.guildId,
    guildSlug: "tsmc",
    channelId,
    messageId: message.id,
    author: {
      id: message.authorId,
      username: `author-${message.authorId.slice(-2)}`,
      globalName: null,
      discriminator: "0",
      bot: false,
      avatar: null,
    },
    content: "hello",
    timestamp: message.timestamp,
    editedTimestamp: null,
    type: 0,
    flags: "0",
    pinned: false,
    tts: false,
    attachments: [],
    referencedMessageId: null,
    rawSha256: sha256(message.id),
    deletion:
      message.deletedAt === undefined
        ? null
        : { detectedAt: message.deletedAt, detectedInSnapshotId: snapshotId },
  });
}

async function writeChannel(
  store: CorpusStore,
  snapshot: TestSnapshot,
  channel: TestChannel,
) {
  const projection = channel.messages.map((message) =>
    currentMessage(channel.id, snapshot.snapshotId, message),
  );
  const ordered = [...projection].sort((a, b) =>
    BigInt(a.messageId) < BigInt(b.messageId) ? -1 : 1,
  );
  const projectionObject = await writeChannelProjection({
    store,
    guildId: TSMC.guildId,
    channelId: channel.id,
    snapshotId: snapshot.snapshotId,
    projectionNdjson: serializeProjection(
      projection,
      CURRENT_PROJECTION_SCHEMA_VERSION,
    ),
    writtenAt: snapshot.createdAt,
  });
  const manifest = ChannelCompletenessManifestSchema.parse({
    schemaVersion: CURRENT_PROJECTION_SCHEMA_VERSION,
    snapshotId: snapshot.snapshotId,
    ...freshCompletenessFields({
      guildId: TSMC.guildId,
      channelId: channel.id,
      verifiedAt: snapshot.createdAt,
      upperBoundMessageId: ordered.at(-1)?.messageId ?? "1",
    }),
    observationCount: projection.length,
    seedObservationCount: 0,
    duplicateObservationCount: 0,
    uniqueMessageCount: projection.length,
    oldestMessageId: ordered[0]?.messageId ?? null,
    newestMessageId: ordered.at(-1)?.messageId ?? null,
    projectionObjectKey: projectionObject.key,
    projectionSha256: projectionChecksum(
      projection,
      CURRENT_PROJECTION_SCHEMA_VERSION,
    ),
    complete: true,
  });
  return await writeChannelState({
    store,
    guildId: TSMC.guildId,
    channelId: channel.id,
    snapshotId: snapshot.snapshotId,
    manifest,
    writtenAt: snapshot.createdAt,
    uniqueMessageCount: projection.length,
  });
}

function structureClient(snapshot: TestSnapshot) {
  const guildId = TSMC.guildId;
  const members = snapshot.members
    .toSorted((a, b) => (BigInt(a.id) < BigInt(b.id) ? -1 : 1))
    .map((member) => ({
      user: {
        id: member.id,
        username: member.username,
        global_name: member.globalName ?? null,
        ...(member.bot === true ? { bot: true } : {}),
      },
      roles: member.roles ?? [],
      joined_at: member.joinedAt,
    }));
  const responses = new Map<string, unknown>([
    [
      `/guilds/${guildId}?with_counts=true`,
      {
        id: guildId,
        name: "The Storm",
        approximate_member_count:
          snapshot.approximateMemberCount ?? snapshot.members.length,
      },
    ],
    [`/guilds/${guildId}/roles`, []],
    [
      `/guilds/${guildId}/channels`,
      snapshot.channels
        .filter(
          (channel) => (channel.visibility ?? "structure") === "structure",
        )
        .map((channel) => ({
          id: channel.id,
          guild_id: guildId,
          name: channel.name,
          type: 0,
          ...(channel.parentId === undefined
            ? {}
            : { parent_id: channel.parentId }),
        })),
    ],
    [`/guilds/${guildId}/emojis`, []],
    [`/guilds/${guildId}/stickers`, []],
  ]);
  for (let offset = 0; offset <= members.length; offset += 1000) {
    const page = members.slice(offset, offset + 1000);
    const after = offset === 0 ? "0" : members[offset - 1]?.user.id;
    responses.set(
      `/guilds/${guildId}/members?limit=1000&after=${String(after)}`,
      page,
    );
    if (page.length < 1000) break;
  }
  return {
    get: <T>(
      path: string,
      schema: z.ZodType<T>,
    ): Promise<DiscordRestResponse<T>> => {
      if (!responses.has(path)) {
        return Promise.reject(new Error(`unexpected request ${path}`));
      }
      const rawBody = JSON.stringify(responses.get(path));
      return Promise.resolve({
        data: schema.parse(JSON.parse(rawBody)),
        rawBody,
        requestedAt: snapshot.createdAt,
        completedAt: snapshot.createdAt,
        retryCount: 0,
        rateLimit: {
          limit: null,
          remaining: null,
          resetAfterSeconds: null,
          bucket: null,
        },
      });
    },
  };
}

/**
 * Writes one complete, internally consistent TSMC snapshot (channel states,
 * inventory, structure and the snapshot document) into the store.
 */
export async function seedSnapshot(
  store: CorpusStore,
  snapshot: TestSnapshot,
): Promise<void> {
  const states = [];
  for (const channel of snapshot.channels) {
    states.push(await writeChannel(store, snapshot, channel));
  }
  const entries = snapshot.channels
    .filter((channel) => channel.visibility !== "unlisted")
    .map((channel) => ({
      guildId: TSMC.guildId,
      channelId: channel.id,
      parentId: channel.parentId ?? null,
      name: channel.name,
      type: 0,
      archived: false,
      locked: false,
      scopeDecision: "include",
      discoveredAt: snapshot.createdAt,
    }));
  const inventory = GuildInventorySchema.parse({
    schemaVersion: 1,
    guildId: TSMC.guildId,
    guildSlug: "tsmc",
    guildName: "The Storm",
    discoveredAt: snapshot.createdAt,
    denylistedChannelIds: [],
    entries,
    sha256: sha256(JSON.stringify(entries)),
  });
  const inventoryObject = await putImmutableObject({
    store,
    key: `guilds/${TSMC.guildId}/inventory/${inventory.sha256}.json`,
    body: jsonBytes(inventory),
    contentType: "application/json",
    writtenAt: snapshot.createdAt,
  });
  const { structureObject } = await captureGuildStructure({
    client: structureClient(snapshot),
    store,
    profile: TSMC,
    snapshotId: snapshot.snapshotId,
    capturedAt: snapshot.createdAt,
  });
  const ids = snapshot.channels.map((channel) => channel.id);
  await putImmutableObject({
    store,
    key: `guilds/${TSMC.guildId}/snapshots/${snapshot.snapshotId}.json`,
    body: jsonBytes({
      schemaVersion: 2,
      snapshotId: snapshot.snapshotId,
      guildId: TSMC.guildId,
      createdAt: snapshot.createdAt,
      inventoryObject,
      structureObject,
      channelManifestObjects: states.map((state) => state.manifestObject),
      expectedChannelIds: ids,
      completeChannelIds: ids,
      uniqueMessageCount: states.reduce(
        (total, state) => total + state.uniqueMessageCount,
        0,
      ),
      complete: true,
    }),
    contentType: "application/json",
    writtenAt: snapshot.createdAt,
  });
}
