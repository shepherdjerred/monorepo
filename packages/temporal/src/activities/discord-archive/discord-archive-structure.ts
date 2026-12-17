import { Context } from "@temporalio/activity";
import { z } from "zod/v4";
import {
  StoredObjectSchema,
  type StoredObject,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import { DiscordApiChannelSchema } from "#shared/discord-archive/discord-api-schemas.ts";
import {
  CaptureStructureInputSchema,
  CaptureStructureResultSchema,
  DISCORD_MEMBER_PAGE_SIZE,
  DiscordStructureEmojiSchema,
  DiscordStructureGuildSchema,
  DiscordStructureMemberSchema,
  DiscordStructureRoleSchema,
  DiscordStructureStickerSchema,
  GuildStructureManifestSchema,
  guildStructureManifestKey,
  guildStructurePrefix,
  type CaptureStructureInput,
  type CaptureStructureResult,
  type GuildStructureManifest,
} from "#shared/discord-archive/discord-archive-structure.ts";
import { compareSnowflakes } from "#shared/discord-archive/discord-archive-projection.ts";
import type { DiscordRestClient } from "#shared/discord-archive/discord-rest-client.ts";
import type { GuildProfile } from "#shared/discord-archive/guild-profile-registry.ts";
import { resolveGuildProfile } from "#shared/discord-archive/guild-profiles.ts";
import {
  discordArchiveStructureCapturesTotal,
  discordArchiveStructureChannels,
  discordArchiveStructureMembers,
  discordArchiveStructureRoles,
} from "#observability/metrics-discord-archive.ts";
import { createArchiveDiscordClient } from "./discord-archive-client.ts";
import { verifyBotApplication } from "./discord-archive-discord.ts";
import { jsonBytes } from "./discord-archive-io.ts";
import {
  createArchiveStore,
  type CorpusStore,
} from "./discord-archive-store.ts";
import {
  putImmutableObject,
  readObject,
  readVerifiedObject,
} from "./discord-archive-storage.ts";

export type StructureCaptureProgress = {
  phase: "structure-members" | "structure-write";
  artifact: string;
  members: number;
};

type CaptureContext = {
  client: Pick<DiscordRestClient, "get">;
  store: CorpusStore;
  prefix: string;
  capturedAt: string;
  onProgress: (progress: StructureCaptureProgress) => void;
};

const encoder = new TextEncoder();
const decoder = new TextDecoder();

type Captured<T> = { object: StoredObject; data: T };

/**
 * Captures one single-request JSON artifact, resuming from a previous attempt.
 *
 * A retried activity must not refetch and collide with an object an earlier
 * attempt already wrote (live data moves between attempts). An existing
 * object is a verbatim capture, so it is validated and reused as-is; only
 * missing artifacts are fetched. The stored bytes are Discord's response body.
 */
async function captureJsonArtifact<T>(
  context: CaptureContext,
  input: { name: string; path: string; schema: z.ZodType<T> },
): Promise<Captured<T>> {
  const key = `${context.prefix}/${input.name}.json`;
  const existing = await readObject({ store: context.store, key });
  if (existing !== undefined) {
    const data = input.schema.parse(JSON.parse(decoder.decode(existing)));
    return {
      data,
      object: await putImmutableObject({
        store: context.store,
        key,
        body: existing,
        contentType: "application/json",
        writtenAt: context.capturedAt,
      }),
    };
  }
  const response = await context.client.get(input.path, input.schema);
  const body = encoder.encode(response.rawBody);
  return {
    data: response.data,
    object: await putImmutableObject({
      store: context.store,
      key,
      body,
      contentType: "application/json",
      writtenAt: context.capturedAt,
    }),
  };
}

export function parseMembersNdjson(bytes: Uint8Array) {
  return decoder
    .decode(bytes)
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => DiscordStructureMemberSchema.parse(JSON.parse(line)));
}

/** Pages the whole member list, ascending by user ID, until a short page. */
async function fetchAllMembers(
  context: CaptureContext,
  guildId: string,
): Promise<z.infer<typeof DiscordStructureMemberSchema>[]> {
  const members: z.infer<typeof DiscordStructureMemberSchema>[] = [];
  let after = "0";
  for (;;) {
    const page = await context.client.get(
      `/guilds/${guildId}/members?limit=${String(DISCORD_MEMBER_PAGE_SIZE)}&after=${after}`,
      z.array(DiscordStructureMemberSchema),
    );
    if (page.data.length > DISCORD_MEMBER_PAGE_SIZE) {
      throw new Error(
        `Discord returned ${String(page.data.length)} members for a page limited to ${String(DISCORD_MEMBER_PAGE_SIZE)}`,
      );
    }
    for (const member of page.data) {
      if (compareSnowflakes(member.user.id, after) <= 0) {
        throw new Error(
          `Discord member page is not strictly ascending: ${member.user.id} follows ${after}`,
        );
      }
      after = member.user.id;
      members.push(member);
    }
    context.onProgress({
      phase: "structure-members",
      artifact: "members.ndjson",
      members: members.length,
    });
    if (page.data.length < DISCORD_MEMBER_PAGE_SIZE) {
      return members;
    }
  }
}

async function captureMembersArtifact(
  context: CaptureContext,
  guildId: string,
): Promise<Captured<z.infer<typeof DiscordStructureMemberSchema>[]>> {
  const key = `${context.prefix}/members.ndjson`;
  const existing = await readObject({ store: context.store, key });
  const members =
    existing === undefined
      ? await fetchAllMembers(context, guildId)
      : parseMembersNdjson(existing);
  const body =
    existing ??
    encoder.encode(
      members.map((member) => `${JSON.stringify(member)}\n`).join(""),
    );
  return {
    data: members,
    object: await putImmutableObject({
      store: context.store,
      key,
      body,
      contentType: "application/x-ndjson",
      writtenAt: context.capturedAt,
    }),
  };
}

/**
 * Captures the guild structure into immutable objects under
 * `guilds/{guildId}/structure/{snapshotId}/` and writes the manifest last, so
 * a manifest implies every object exists. Reads everything before it writes
 * the member list, and any Discord authorization failure (a missing Server
 * Members intent or permission) throws without writing a manifest.
 */
export async function captureGuildStructure(input: {
  client: Pick<DiscordRestClient, "get">;
  store: CorpusStore;
  profile: GuildProfile;
  snapshotId: string;
  capturedAt: string;
  onProgress?: (progress: StructureCaptureProgress) => void;
}): Promise<CaptureStructureResult> {
  const { profile } = input;
  const guildId = profile.guildId;
  const context: CaptureContext = {
    client: input.client,
    store: input.store,
    prefix: guildStructurePrefix({ guildId, snapshotId: input.snapshotId }),
    capturedAt: input.capturedAt,
    onProgress:
      input.onProgress ??
      (() => {
        // Progress is optional outside an activity.
      }),
  };

  // Deliberately sequential: the one-request-per-second ceiling applies here
  // as it does to message pagination.
  const guild = await captureJsonArtifact(context, {
    name: "guild",
    path: `/guilds/${guildId}?with_counts=true`,
    schema: DiscordStructureGuildSchema,
  });
  if (guild.data.id !== guildId) {
    throw new Error(
      `Discord returned guild ${guild.data.id} for profile ${profile.key} guild ${guildId}`,
    );
  }
  const roles = await captureJsonArtifact(context, {
    name: "roles",
    path: `/guilds/${guildId}/roles`,
    schema: z.array(DiscordStructureRoleSchema),
  });
  const channels = await captureJsonArtifact(context, {
    name: "channels",
    path: `/guilds/${guildId}/channels`,
    // The same closed channel-type union inventory discovery uses: an unknown
    // type fails the capture instead of being stored unreviewed.
    schema: z.array(DiscordApiChannelSchema),
  });
  const emojis = await captureJsonArtifact(context, {
    name: "emojis",
    path: `/guilds/${guildId}/emojis`,
    schema: z.array(DiscordStructureEmojiSchema),
  });
  const stickers = await captureJsonArtifact(context, {
    name: "stickers",
    path: `/guilds/${guildId}/stickers`,
    schema: z.array(DiscordStructureStickerSchema),
  });
  const members = await captureMembersArtifact(context, guildId);

  const manifest = GuildStructureManifestSchema.parse({
    schemaVersion: 1,
    snapshotId: input.snapshotId,
    guildId,
    capturedAt: input.capturedAt,
    counts: {
      members: members.data.length,
      roles: roles.data.length,
      channels: channels.data.length,
      emojis: emojis.data.length,
      stickers: stickers.data.length,
    },
    approximateMemberCount: guild.data.approximate_member_count,
    objects: {
      guild: guild.object,
      roles: roles.object,
      channels: channels.object,
      emojis: emojis.object,
      stickers: stickers.object,
      members: members.object,
    },
  });
  context.onProgress({
    phase: "structure-write",
    artifact: "manifest.json",
    members: members.data.length,
  });
  const structureObject = await putImmutableObject({
    store: input.store,
    key: guildStructureManifestKey({ guildId, snapshotId: input.snapshotId }),
    body: jsonBytes(manifest),
    contentType: "application/json",
    writtenAt: input.capturedAt,
  });
  return CaptureStructureResultSchema.parse({
    structureObject,
    counts: manifest.counts,
  });
}

function setStructureGauges(
  guild: string,
  counts: GuildStructureManifest["counts"],
): void {
  discordArchiveStructureMembers.set({ guild }, counts.members);
  discordArchiveStructureRoles.set({ guild }, counts.roles);
  discordArchiveStructureChannels.set({ guild }, counts.channels);
}

/**
 * Activity: captures the daily structure snapshot for a guild profile that
 * has `captureStructure` set, before any channel capture.
 */
export async function captureDiscordArchiveStructure(
  rawInput: CaptureStructureInput,
): Promise<CaptureStructureResult> {
  const input = CaptureStructureInputSchema.parse(rawInput);
  const profile = resolveGuildProfile(input.guild);
  if (!profile.captureStructure) {
    throw new Error(
      `guild ${profile.key} does not capture structure; refusing to run structure capture`,
    );
  }
  const client = createArchiveDiscordClient(profile, "capture-structure");
  try {
    // A backfill runs from an approved inventory without discovery, so this
    // activity proves the application and its intents itself.
    await verifyBotApplication(client, profile);
    const result = await captureGuildStructure({
      client,
      store: createArchiveStore(profile),
      profile,
      snapshotId: input.snapshotId,
      capturedAt: input.capturedAt,
      onProgress: (progress) => {
        Context.current().heartbeat(progress);
      },
    });
    setStructureGauges(profile.key, result.counts);
    discordArchiveStructureCapturesTotal.inc({
      guild: profile.key,
      outcome: "success",
    });
    return result;
  } catch (error: unknown) {
    discordArchiveStructureCapturesTotal.inc({
      guild: profile.key,
      outcome: "failure",
    });
    throw error;
  }
}

/** Reads and checksum-verifies a stored structure manifest. */
export async function readGuildStructureManifest(input: {
  store: CorpusStore;
  structureObject: StoredObject;
}): Promise<GuildStructureManifest> {
  const object = StoredObjectSchema.parse(input.structureObject);
  const bytes = await readVerifiedObject({
    store: input.store,
    key: object.key,
    expectedSha256: object.sha256,
  });
  return GuildStructureManifestSchema.parse(JSON.parse(decoder.decode(bytes)));
}

function countJsonArray(bytes: Uint8Array): number {
  return z.array(z.unknown()).parse(JSON.parse(decoder.decode(bytes))).length;
}

/**
 * Proves a snapshot's structure manifest is intact: the manifest belongs to
 * the snapshot, every object it names exists with the recorded checksum, and
 * the recorded counts match the stored objects.
 */
export async function verifyGuildStructureObjects(input: {
  store: CorpusStore;
  guildId: string;
  snapshotId: string;
  structureObject: StoredObject;
}): Promise<GuildStructureManifest> {
  const expectedKey = guildStructureManifestKey(input);
  if (input.structureObject.key !== expectedKey) {
    throw new Error(
      `structure manifest ${input.structureObject.key} is not ${expectedKey}`,
    );
  }
  const manifest = await readGuildStructureManifest(input);
  if (
    manifest.guildId !== input.guildId ||
    manifest.snapshotId !== input.snapshotId
  ) {
    throw new Error(
      `structure manifest ${expectedKey} belongs to guild ${manifest.guildId} snapshot ${manifest.snapshotId}`,
    );
  }
  const prefix = guildStructurePrefix(input);
  const parts = [
    ["guild.json", manifest.objects.guild],
    ["roles.json", manifest.objects.roles],
    ["channels.json", manifest.objects.channels],
    ["emojis.json", manifest.objects.emojis],
    ["stickers.json", manifest.objects.stickers],
    ["members.ndjson", manifest.objects.members],
  ] as const;
  const stored: Uint8Array[] = [];
  for (const [file, object] of parts) {
    if (object.key !== `${prefix}/${file}`) {
      throw new Error(
        `structure object ${object.key} is not ${prefix}/${file}`,
      );
    }
    stored.push(
      await readVerifiedObject({
        store: input.store,
        key: object.key,
        expectedSha256: object.sha256,
      }),
    );
  }
  const [, roles, channels, emojis, stickers, members] = stored;
  if (
    roles === undefined ||
    channels === undefined ||
    emojis === undefined ||
    stickers === undefined ||
    members === undefined
  ) {
    throw new Error("structure verification did not read every object");
  }
  const counted = {
    members: parseMembersNdjson(members).length,
    roles: countJsonArray(roles),
    channels: countJsonArray(channels),
    emojis: countJsonArray(emojis),
    stickers: countJsonArray(stickers),
  };
  if (JSON.stringify(counted) !== JSON.stringify(manifest.counts)) {
    throw new Error(
      `structure manifest counts ${JSON.stringify(manifest.counts)} do not match stored objects ${JSON.stringify(counted)}`,
    );
  }
  return manifest;
}

/** Restores a guild's structure gauges from a published snapshot after a worker restart. */
export async function restoreStructureMetrics(input: {
  store: CorpusStore;
  guild: string;
  structureObject: StoredObject;
}): Promise<void> {
  const manifest = await readGuildStructureManifest(input);
  setStructureGauges(input.guild, manifest.counts);
}
