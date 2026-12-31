import {
  comparePersonIds,
  SELF_PERSON_REF,
  type DiscordAccountId,
  type DiscordGuildId,
  type LeaguePuuid,
  type PersonId,
  type PersonRef,
} from "@scout-for-lol/data";
import { viewerGuildIds, type ViewerScope } from "#src/lib/viewer/scope.ts";
import { playersLinkedTo } from "#src/database/identity/account.ts";
import { prisma } from "#src/database/index.ts";
import { MULTI_GUILD_SERVER_ORDER } from "#src/database/tenancy/prisma.ts";
import { notFound } from "#src/lib/player-admin/shared.ts";

/**
 * The only reader of `Player` rows for a consumer page. It takes a
 * {@link ViewerScope}, so a page cannot name a server of its own, and what it
 * returns is already everyone the viewer may see.
 */

const SCOPED_PLAYER_SELECT = {
  id: true,
  alias: true,
  serverId: true,
  discordId: true,
  accounts: {
    select: {
      puuid: true,
      riotGameName: true,
      riotTagLine: true,
      region: true,
      riotIdUpdatedAt: true,
      lastMatchTime: true,
      lastCheckedAt: true,
    },
  },
} as const;

export type ScopedAccount = {
  puuid: LeaguePuuid;
  riotGameName: string | null;
  riotTagLine: string | null;
  /** Null for a linked Riot account: Riot's proof does not say. */
  region: string | null;
  riotIdUpdatedAt: Date | null;
  lastMatchTime: Date | null;
  lastCheckedAt: Date | null;
};

export type ScopedPlayer = {
  id: PersonId;
  alias: string;
  /** Null for the person asking when no server of theirs tracks them. */
  serverId: DiscordGuildId | null;
  discordId: DiscordAccountId | null;
  /** This row is the person asking. The one test for it: never compare IDs. */
  isViewer: boolean;
  accounts: ScopedAccount[];
};

type PlayerRow = Omit<ScopedPlayer, "isViewer">;

function scoped(viewer: ViewerScope, row: PlayerRow): ScopedPlayer {
  return {
    ...row,
    // A row nobody linked has no Discord ID, and neither may the viewer.
    isViewer: viewer.discordId !== null && row.discordId === viewer.discordId,
  };
}

/**
 * The person asking as a player of no server, from the Riot accounts they
 * proved are theirs. Named by Riot ID: what a server calls them is private to
 * that server. Null when they have linked none.
 */
export function selfPlayer(viewer: ViewerScope): ScopedPlayer | null {
  const [first] = viewer.ownAccounts;
  if (first === undefined) return null;
  return {
    id: SELF_PERSON_REF,
    alias: `${first.gameName}#${first.tagLine}`,
    serverId: null,
    discordId: viewer.discordId,
    isViewer: true,
    accounts: viewer.ownAccounts.map((account) => ({
      puuid: account.puuid,
      riotGameName: account.gameName,
      riotTagLine: account.tagLine,
      region: null,
      riotIdUpdatedAt: null,
      lastMatchTime: null,
      lastCheckedAt: null,
    })),
  };
}

/**
 * Everyone the viewer may see: the players of their servers, or the viewer
 * alone when they share none. Someone who shares a server is only ever the
 * players those servers track, so linking Riot adds nobody to their pages.
 */
export async function loadPeopleInScope(
  viewer: ViewerScope,
): Promise<ScopedPlayer[]> {
  if (viewer.audience !== "server") {
    const self = selfPlayer(viewer);
    return self === null ? [] : [self];
  }
  const rows = await prisma.player.findMany({
    where: { serverId: { in: viewerGuildIds(viewer) } },
    orderBy: MULTI_GUILD_SERVER_ORDER,
    select: SCOPED_PLAYER_SELECT,
  });
  return rows.map((row) => scoped(viewer, row));
}

/** The row a reference names among people already loaded for the viewer. */
export function findPersonRef(
  players: readonly ScopedPlayer[],
  ref: PersonRef,
): ScopedPlayer | undefined {
  return ref === SELF_PERSON_REF
    ? players
        .filter((player) => player.isViewer)
        .toSorted((left, right) => comparePersonIds(left.id, right.id))[0]
    : players.find((player) => player.id === ref);
}

/**
 * One person the viewer may see. Anyone else does not exist, and is told apart
 * from "Scout cannot check your servers right now", which is not a no.
 */
export async function requirePersonInScope(
  viewer: ViewerScope,
  ref: PersonRef,
): Promise<ScopedPlayer> {
  if (viewer.audience !== "server") {
    const self = ref === SELF_PERSON_REF ? selfPlayer(viewer) : null;
    if (self !== null) return self;
    if (viewer.servers.state === "unavailable") throw viewer.servers.error;
    throw notFound("Player was not found");
  }
  const row = await prisma.player.findFirst({
    where: {
      ...(ref === SELF_PERSON_REF
        ? playersLinkedTo(viewer.discordId)
        : { id: ref }),
      serverId: { in: viewerGuildIds(viewer) },
    },
    orderBy: { id: "asc" },
    select: SCOPED_PLAYER_SELECT,
  });
  if (row === null) throw notFound("Player was not found");
  return scoped(viewer, row);
}
