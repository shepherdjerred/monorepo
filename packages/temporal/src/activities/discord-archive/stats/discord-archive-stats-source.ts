import { z } from "zod/v4";
import { DiscordApiChannelSchema } from "#shared/discord-archive/discord-api-schemas.ts";
import {
  GuildSnapshotSchema,
  type GuildSnapshot,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import {
  DiscordStructureGuildSchema,
  type DiscordStructureMember,
} from "#shared/discord-archive/discord-archive-structure.ts";
import { sha256 } from "#shared/discord-archive/discord-archive-projection.ts";
import {
  buildChannelInfo,
  DailyStatsAccumulator,
  type ChannelInfo,
} from "#shared/discord-archive/analytics/daily-stats.ts";
import type { LedgerMemberSnapshot } from "#shared/discord-archive/analytics/member-ledger.ts";
import type { GuildProfile } from "#shared/discord-archive/guild-profile-registry.ts";
import { readBaselineProjection } from "#activities/discord-archive/discord-archive-baseline.ts";
import { loadStateManifest } from "#activities/discord-archive/discord-archive-io.ts";
import type { CorpusStore } from "#activities/discord-archive/discord-archive-store.ts";
import {
  LatestSnapshotPointerSchema,
  readObject,
  readRequiredObject,
  readSnapshotInventory,
  readVerifiedObject,
} from "#activities/discord-archive/discord-archive-storage.ts";
import {
  parseMembersNdjson,
  verifyGuildStructureObjects,
} from "#activities/discord-archive/discord-archive-structure.ts";

const decoder = new TextDecoder();

/**
 * Loads one snapshot by ID. Snapshot documents are immutable and keyed by ID;
 * when the snapshot is the published latest, its bytes are also checked against
 * the checksum recorded in `latest.json`. Every object the snapshot names is
 * then read through checksum-verified readers.
 */
export async function loadSnapshotById(input: {
  store: CorpusStore;
  profile: GuildProfile;
  snapshotId: string;
}): Promise<GuildSnapshot> {
  const { store, profile, snapshotId } = input;
  const key = `guilds/${profile.guildId}/snapshots/${snapshotId}.json`;
  const bytes = await readRequiredObject({ store, key });
  const snapshot = GuildSnapshotSchema.parse(JSON.parse(decoder.decode(bytes)));
  if (
    snapshot.guildId !== profile.guildId ||
    snapshot.snapshotId !== snapshotId
  ) {
    throw new Error(
      `snapshot ${key} describes guild ${snapshot.guildId} snapshot ${snapshot.snapshotId}`,
    );
  }
  const pointerBytes = await readObject({
    store,
    key: `guilds/${profile.guildId}/snapshots/latest.json`,
  });
  if (pointerBytes !== undefined) {
    const pointer = LatestSnapshotPointerSchema.parse(
      JSON.parse(decoder.decode(pointerBytes)),
    );
    if (
      pointer.snapshotId === snapshotId &&
      pointer.snapshotSha256 !== sha256(bytes)
    ) {
      throw new Error(
        `snapshot ${key} does not match the checksum published in latest.json`,
      );
    }
  }
  return snapshot;
}

export type StatsSource = {
  snapshot: GuildSnapshot;
  /** Discord's own member count from the structure snapshot's guild.json. */
  approximateMemberCount: number;
  members: LedgerMemberSnapshot[];
  accumulator: DailyStatsAccumulator;
  channelInfo: Map<string, ChannelInfo>;
};

function ledgerMember(member: DiscordStructureMember): LedgerMemberSnapshot {
  return {
    userId: member.user.id,
    username: member.user.username,
    globalName: member.user.global_name ?? null,
    bot: member.user.bot ?? false,
    roleIds: member.roles,
    joinedAt: member.joined_at,
  };
}

/**
 * Reads everything a stats publish needs from one verified snapshot: its
 * structure (member list, member count, channel names) and the full message
 * history of every channel, streamed one channel at a time into the
 * accumulator.
 */
export async function collectStatsSource(input: {
  store: CorpusStore;
  profile: GuildProfile;
  snapshot: GuildSnapshot;
  onChannel: (progress: { done: number; total: number }) => void;
}): Promise<StatsSource> {
  const { store, profile, snapshot } = input;
  if (snapshot.structureObject === null) {
    throw new Error(
      `snapshot ${snapshot.snapshotId} of ${profile.key} has no structure object; cannot publish analytics`,
    );
  }
  const structure = await verifyGuildStructureObjects({
    store,
    guildId: profile.guildId,
    snapshotId: snapshot.snapshotId,
    structureObject: snapshot.structureObject,
  });
  if (Date.parse(structure.capturedAt) !== Date.parse(snapshot.createdAt)) {
    throw new Error(
      `structure captured ${structure.capturedAt} does not belong to snapshot created ${snapshot.createdAt}`,
    );
  }
  const readJson = async (object: { key: string; sha256: string }) =>
    JSON.parse(
      decoder.decode(
        await readVerifiedObject({
          store,
          key: object.key,
          expectedSha256: object.sha256,
        }),
      ),
    ) as unknown;
  const guild = DiscordStructureGuildSchema.parse(
    await readJson(structure.objects.guild),
  );
  if (guild.approximate_member_count !== structure.approximateMemberCount) {
    throw new Error(
      `guild.json member count ${String(guild.approximate_member_count)} does not match the structure manifest's ${String(structure.approximateMemberCount)}`,
    );
  }
  const structureChannels = z
    .array(DiscordApiChannelSchema)
    .parse(await readJson(structure.objects.channels));
  const members = parseMembersNdjson(
    await readVerifiedObject({
      store,
      key: structure.objects.members.key,
      expectedSha256: structure.objects.members.sha256,
    }),
  ).map((member) => ledgerMember(member));

  const inventory = await readSnapshotInventory({ store, snapshot });
  const channelInfo = buildChannelInfo({
    inventory: inventory.entries,
    structureChannels,
  });

  const accumulator = new DailyStatsAccumulator();
  const total = snapshot.channelManifestObjects.length;
  let done = 0;
  for (const object of snapshot.channelManifestObjects) {
    // The snapshot lists manifest objects, not channel IDs; the shared
    // baseline reader then re-checks identity and the projection checksum.
    const { channelId } = await loadStateManifest(store, object.key);
    const { baseline, messages } = await readBaselineProjection({
      store,
      manifestKey: object.key,
      guildId: profile.guildId,
      channelId,
    });
    if (messages.length !== baseline.uniqueMessageCount) {
      throw new Error(
        `channel ${channelId} projection has ${String(messages.length)} messages, manifest says ${String(baseline.uniqueMessageCount)}`,
      );
    }
    accumulator.addChannel(channelId, messages);
    done += 1;
    input.onChannel({ done, total });
  }
  return {
    snapshot,
    approximateMemberCount: guild.approximate_member_count,
    members,
    accumulator,
    channelInfo,
  };
}
