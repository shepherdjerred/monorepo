import { z } from "zod/v4";
import {
  GuildInventorySchema,
  type GuildInventory,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import {
  DiscordApiChannelSchema,
  type DiscordApiChannel,
} from "#shared/discord-archive/discord-api-schemas.ts";
import { sha256 } from "#shared/discord-archive/discord-archive-projection.ts";
import { canReadChannelHistory, scopeEntry } from "./discord-archive-scope.ts";
import {
  requireMessageContentIntent,
  type DiscordRestClient,
} from "#shared/discord-archive/discord-rest-client.ts";
import type { GuildProfile } from "#shared/discord-archive/guild-profile-registry.ts";

const DiscordGuildSchema = z.looseObject({
  id: z.string().regex(/^\d+$/),
  name: z.string(),
  roles: z.array(
    z.looseObject({
      id: z.string().regex(/^\d+$/),
      permissions: z.string().regex(/^\d+$/),
    }),
  ),
});

const DiscordCurrentUserSchema = z.looseObject({
  id: z.string().regex(/^\d+$/),
});

const DiscordCurrentApplicationSchema = z.looseObject({
  id: z.string().regex(/^\d+$/),
  flags: z.number().int().nonnegative().optional(),
  flags_new: z.string().regex(/^\d+$/).optional(),
});

const DiscordMemberSchema = z.looseObject({
  roles: z.array(z.string().regex(/^\d+$/)),
});

const ActiveThreadListSchema = z.looseObject({
  threads: z.array(DiscordApiChannelSchema),
});

const ArchivedThreadListSchema = z.looseObject({
  threads: z.array(DiscordApiChannelSchema),
  has_more: z.boolean(),
});

function supportsPublicThreads(channel: DiscordApiChannel): boolean {
  return (
    channel.type === 0 ||
    channel.type === 5 ||
    channel.type === 15 ||
    channel.type === 16
  );
}

export function discordGuildMemberPath(input: {
  guildId: string;
  botUserId: string;
}): string {
  return `/guilds/${input.guildId}/members/${input.botUserId}`;
}

async function listArchivedPublicThreads(
  client: DiscordRestClient,
  parentChannelId: string,
): Promise<DiscordApiChannel[]> {
  const threads: DiscordApiChannel[] = [];
  let before: string | undefined;
  for (;;) {
    const query = new URLSearchParams({ limit: "100" });
    if (before !== undefined) {
      query.set("before", before);
    }
    const page = await client.get(
      `/channels/${parentChannelId}/threads/archived/public?${query.toString()}`,
      ArchivedThreadListSchema,
    );
    threads.push(...page.data.threads);
    if (!page.data.has_more) {
      return threads;
    }
    const last = page.data.threads.at(-1);
    const cursor = last?.thread_metadata?.archive_timestamp;
    if (cursor === undefined) {
      throw new Error(
        `Discord archived-thread page for ${parentChannelId} has_more but no archive timestamp cursor`,
      );
    }
    before = cursor;
  }
}

function permissionChannelFor(
  channel: DiscordApiChannel,
  channelsById: ReadonlyMap<string, DiscordApiChannel>,
): DiscordApiChannel {
  if (channel.type !== 10 && channel.type !== 11) {
    return channel;
  }
  const parentId = channel.parent_id;
  if (parentId === undefined || parentId === null) {
    throw new Error(`public thread ${channel.id} has no parent channel ID`);
  }
  const parent = channelsById.get(parentId);
  if (parent === undefined) {
    throw new Error(
      `public thread ${channel.id} has no discoverable parent ${parentId}`,
    );
  }
  return parent;
}

export function assertPreviouslyCapturedThreadParentsReadable(input: {
  guildId: string;
  botUserId: string;
  roleIds: readonly string[];
  guildRoles: readonly { id: string; permissions: string }[];
  denylist: ReadonlySet<string>;
  baselineInventory: GuildInventory | undefined;
  channelsById: ReadonlyMap<string, DiscordApiChannel>;
}): void {
  if (input.baselineInventory === undefined) {
    return;
  }
  const parentIds = new Set(
    input.baselineInventory.entries
      .filter(
        (entry) =>
          entry.scopeDecision === "include" &&
          (entry.type === 10 || entry.type === 11) &&
          entry.parentId !== null,
      )
      .map((entry) => entry.parentId)
      .filter((parentId) => parentId !== null),
  );
  for (const parentId of parentIds) {
    if (input.denylist.has(parentId)) {
      continue;
    }
    const parent = input.channelsById.get(parentId);
    if (parent === undefined) {
      throw new Error(
        `previously captured public-thread parent ${parentId} is no longer discoverable`,
      );
    }
    if (!supportsPublicThreads(parent)) {
      throw new Error(
        `previously captured public-thread parent ${parentId} no longer supports archived public-thread discovery`,
      );
    }
    if (
      !canReadChannelHistory({
        guildId: input.guildId,
        botUserId: input.botUserId,
        roleIds: input.roleIds,
        guildRoles: input.guildRoles,
        channel: parent,
      })
    ) {
      throw new Error(
        `lost Discord history permission for previously captured public-thread parent ${parentId}`,
      );
    }
  }
}

/**
 * Fails loudly when the bot token in the environment belongs to a different
 * Discord application than the committed guild profile declares. A mismatch
 * means the wrong credential is mounted (or the profile is wrong); either way
 * the rate-limit lease and the captured data would be attributed incorrectly.
 */
export function assertApplicationMatchesProfile(input: {
  profile: GuildProfile;
  applicationId: string;
}): void {
  if (input.applicationId !== input.profile.applicationId) {
    throw new Error(
      `Discord application ${input.applicationId} for ${input.profile.tokenEnv} does not match guild profile ${input.profile.key} application ${input.profile.applicationId}`,
    );
  }
}

/**
 * Proves the mounted token belongs to the profile's application and that the
 * application has the privileged intents the profile needs: Message Content
 * always, plus Server Members when the profile captures structure. Fails
 * loudly; a missing intent would otherwise surface as an empty-content capture
 * or a 403 on the member list.
 */
export async function verifyBotApplication(
  client: Pick<DiscordRestClient, "get">,
  profile: GuildProfile,
): Promise<{ botUserId: string }> {
  const userResponse = await client.get("/users/@me", DiscordCurrentUserSchema);
  const applicationResponse = await client.get(
    "/oauth2/applications/@me",
    DiscordCurrentApplicationSchema,
  );
  assertApplicationMatchesProfile({
    profile,
    applicationId: applicationResponse.data.id,
  });
  requireMessageContentIntent({
    applicationId: applicationResponse.data.id,
    botUserId: userResponse.data.id,
    requireGuildMembers: profile.captureStructure,
    ...(applicationResponse.data.flags === undefined
      ? {}
      : { flags: applicationResponse.data.flags }),
    ...(applicationResponse.data.flags_new === undefined
      ? {}
      : { flagsNew: applicationResponse.data.flags_new }),
  });
  return { botUserId: userResponse.data.id };
}

export async function discoverGuildInventory(input: {
  client: DiscordRestClient;
  profile: GuildProfile;
  discoveredAt: string;
  baselineInventory?: GuildInventory;
}): Promise<GuildInventory> {
  const { client, profile } = input;
  const guildId = profile.guildId;
  // Deliberately sequential: the same one-request-per-second ceiling applies
  // during inventory, not only during message pagination.
  const guildResponse = await client.get(
    `/guilds/${guildId}`,
    DiscordGuildSchema,
  );
  const { botUserId } = await verifyBotApplication(client, profile);
  const memberResponse = await client.get(
    discordGuildMemberPath({
      guildId,
      botUserId,
    }),
    DiscordMemberSchema,
  );
  const channelsResponse = await client.get(
    `/guilds/${guildId}/channels`,
    z.array(DiscordApiChannelSchema),
  );
  const active = await client.get(
    `/guilds/${guildId}/threads/active`,
    ActiveThreadListSchema,
  );

  const denylist = new Set(profile.denylistChannelIds);
  const guildChannelsById = new Map(
    channelsResponse.data.map((channel) => [channel.id, channel]),
  );
  assertPreviouslyCapturedThreadParentsReadable({
    guildId,
    botUserId,
    roleIds: memberResponse.data.roles,
    guildRoles: guildResponse.data.roles,
    denylist,
    baselineInventory: input.baselineInventory,
    channelsById: guildChannelsById,
  });
  const parentChannels = channelsResponse.data.filter((channel) => {
    return (
      supportsPublicThreads(channel) &&
      !denylist.has(channel.id) &&
      canReadChannelHistory({
        guildId,
        botUserId,
        roleIds: memberResponse.data.roles,
        guildRoles: guildResponse.data.roles,
        channel,
      })
    );
  });
  const archivedPages: DiscordApiChannel[][] = [];
  for (const parent of parentChannels) {
    archivedPages.push(await listArchivedPublicThreads(client, parent.id));
  }

  const byId = new Map<string, DiscordApiChannel>();
  for (const channel of [
    ...channelsResponse.data,
    ...active.data.threads,
    ...archivedPages.flat(),
  ]) {
    byId.set(channel.id, channel);
  }
  const entries = [...byId.values()]
    .map((channel) => {
      return scopeEntry({
        guildId,
        botUserId,
        memberRoleIds: memberResponse.data.roles,
        guildRoles: guildResponse.data.roles,
        denylist,
        discoveredAt: input.discoveredAt,
        channel,
        permissionChannel: permissionChannelFor(channel, byId),
      });
    })
    .toSorted((left, right) => left.channelId.localeCompare(right.channelId));

  const unsigned = {
    schemaVersion: 1,
    guildId,
    guildSlug: profile.key,
    guildName: guildResponse.data.name,
    discoveredAt: input.discoveredAt,
    denylistedChannelIds: [...denylist].toSorted(),
    entries,
  };
  return GuildInventorySchema.parse({
    ...unsigned,
    sha256: sha256(JSON.stringify(unsigned)),
  });
}
