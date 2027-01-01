/**
 * Which of a signed-in person's servers they can read one resource in — for the
 * lists that span servers ("your competitions", "your reports").
 *
 * The decision per server is {@link resolveGuildPermissions}, the very check
 * `guildProcedure` runs to open an item in its own server, re-run on every
 * request. Only servers that actually hold a matching item are asked about, so
 * the cost follows what there is to show, not how many servers someone is in.
 *
 * A server Discord cannot answer for is left out and reported as `partial`: it
 * is neither shown on a guess nor allowed to fail everyone else's items.
 */

import { TRPCError } from "@trpc/server";
import type { z } from "zod";
import {
  DiscordGuildIdSchema,
  type DiscordGuildId,
  type PermissionSet,
} from "@scout-for-lol/data";
import type { AccountUser, DiscordLinkedUser } from "#src/lib/account-user.ts";
import { resolveGuildPermissions } from "#src/trpc/guild-permission.ts";
import { fetchUserGuildsForRequest } from "#src/trpc/discord-upstream.ts";
import { mapInBatches } from "#src/utils/map-in-batches.ts";

const CHECKS_AT_ONCE = 5;

export type ReadableGuild = {
  readonly name: string;
  readonly permissions: PermissionSet;
};

export type ReadableGuilds = {
  readonly guilds: ReadonlyMap<DiscordGuildId, ReadableGuild>;
  readonly partial: boolean;
};

/**
 * One server's verdict. Not a member, Scout gone and a missing permission are
 * all a quiet "no"; only an unanswerable Discord is "unchecked".
 */
async function checkGuild(
  user: DiscordLinkedUser,
  guildId: DiscordGuildId,
  resource: "competitions" | "reports",
  resolve: typeof resolveGuildPermissions,
): Promise<PermissionSet | "denied" | "unchecked"> {
  try {
    const permissions = await resolve(user, guildId);
    return permissions.can(resource, "read") ? permissions : "denied";
  } catch (error) {
    if (!(error instanceof TRPCError)) throw error;
    if (error.code === "FORBIDDEN" || error.code === "NOT_FOUND") {
      return "denied";
    }
    if (error.code === "SERVICE_UNAVAILABLE") return "unchecked";
    throw error;
  }
}

export type ReadableGuildsDependencies = {
  readonly memberships: typeof fetchUserGuildsForRequest;
  readonly resolve: typeof resolveGuildPermissions;
};

const LIVE: ReadableGuildsDependencies = {
  memberships: fetchUserGuildsForRequest,
  resolve: resolveGuildPermissions,
};

export async function readableGuildsWithItems(
  params: {
    /** Someone with no Discord is in no server, and is not looked up there. */
    user: AccountUser;
    resource: "competitions" | "reports";
    /** The servers, among the caller's own, that hold something to list. */
    rowsWithItems: (
      memberOf: DiscordGuildId[],
    ) => Promise<readonly { serverId: z.input<typeof DiscordGuildIdSchema> }[]>;
  },
  dependencies: ReadableGuildsDependencies = LIVE,
): Promise<ReadableGuilds> {
  const { resource } = params;
  const { discordId } = params.user;
  if (discordId === null)
    return { guilds: new Map<DiscordGuildId, ReadableGuild>(), partial: false };
  const user = { ...params.user, discordId };
  const memberships = await dependencies.memberships(user);
  const names = new Map(memberships.map((guild) => [guild.id, guild.name]));
  const rows =
    names.size === 0 ? [] : await params.rowsWithItems([...names.keys()]);
  const candidates = rows.map((row) =>
    DiscordGuildIdSchema.parse(row.serverId),
  );

  const verdicts = await mapInBatches(
    candidates,
    CHECKS_AT_ONCE,
    async (guildId) => ({
      guildId,
      verdict: await checkGuild(user, guildId, resource, dependencies.resolve),
    }),
  );

  const guilds = new Map<DiscordGuildId, ReadableGuild>();
  for (const { guildId, verdict } of verdicts) {
    if (verdict === "denied" || verdict === "unchecked") continue;
    const name = names.get(guildId);
    if (name === undefined) {
      throw new Error(`Listed a server the caller is not in: ${guildId}`);
    }
    guilds.set(guildId, { name, permissions: verdict });
  }
  return {
    guilds,
    partial: verdicts.some(({ verdict }) => verdict === "unchecked"),
  };
}
