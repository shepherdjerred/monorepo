import type { DiscordGuildId } from "@scout-for-lol/data";
import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";

/** One Riot account an `accounts` scope reads, and whose it is. */
export type ScopedAccount = {
  readonly puuid: LeaguePuuid;
  readonly riotId: string;
  /** Accounts with the same number are one person's, and count as one. */
  readonly person: number;
};

/**
 * Which population a lake query runs over.
 *
 * `guild` joins the accounts dimension, narrowing match facts to the accounts
 * one Discord server tracks and labelling rows with that server's player
 * aliases. This is what every scheduled and user-authored report uses.
 *
 * `global` skips the accounts join entirely. Match facts already hold one row
 * per participant of every ingested match (`flattenMatch` maps
 * `info.participants` with no tracked-player filter) and already carry
 * `riot_id_game_name` / `riot_id_tagline`, so there is nothing to join.
 *
 * Not joining is what makes the global path *correct*, not merely simpler:
 * accounts rows are written per `(server_id, account)`, so an accounts join
 * with the `server_id` predicate removed would match a PUUID once per server
 * tracking it and silently double-count that account in every aggregate.
 *
 * A discriminated union rather than an optional `serverId` on purpose — a
 * field that merely went missing would let a scheduled report widen to the
 * whole lake by accident. Global has to be asked for.
 */
export type LakeQueryScope =
  | { kind: "guild"; serverId: DiscordGuildId }
  /**
   * The tracked players of several servers at once, merged into people so a
   * player several of them track counts once (see `server-people.ts`). One
   * server is always `guild`, never a one-element list, so a single-server
   * answer is exactly what that server's reports show.
   */
  | { kind: "servers"; serverIds: readonly DiscordGuildId[] }
  /**
   * Named Riot accounts, whoever tracks them. A server's player names and ids
   * are never read, so rows are labelled by Riot ID and carry neither. The
   * caller states whose accounts these are; query text cannot name this scope.
   */
  | { kind: "accounts"; accounts: readonly ScopedAccount[] }
  | { kind: "global" };

export function guildScope(serverId: DiscordGuildId): LakeQueryScope {
  return { kind: "guild", serverId };
}

export const GLOBAL_SCOPE: LakeQueryScope = { kind: "global" };

/** One server is guild scope; several are the merged `servers` scope. */
export function serversScope(
  serverIds: readonly DiscordGuildId[],
): LakeQueryScope {
  const unique = [...new Set(serverIds)];
  const [first, ...rest] = unique;
  if (first === undefined) {
    throw new Error("A server scope needs at least one server.");
  }
  return rest.length === 0
    ? guildScope(first)
    : { kind: "servers", serverIds: unique };
}

/** One person's own accounts, labelled by the first of them. */
export function ownAccountsScope(
  accounts: readonly {
    readonly puuid: LeaguePuuid;
    readonly gameName: string;
    readonly tagLine: string;
  }[],
): LakeQueryScope {
  if (accounts.length === 0) {
    throw new Error("An accounts scope needs at least one account.");
  }
  return {
    kind: "accounts",
    accounts: accounts.map((account) => ({
      puuid: account.puuid,
      riotId: `${account.gameName}#${account.tagLine}`,
      person: 0,
    })),
  };
}

/** Whether rows are a stated set of people, rather than every participant. */
export function isTrackedScope(scope: LakeQueryScope): boolean {
  return scope.kind !== "global";
}

/**
 * The server id a guild-scoped operation requires, or a hard failure.
 *
 * Used by the paths that authorize against an owning server (competitions),
 * which have no meaning without one.
 */
export function requireGuildScope(
  scope: LakeQueryScope,
  what: string,
): DiscordGuildId {
  if (scope.kind !== "guild") {
    throw new Error(`${what} needs exactly one server's scope.`);
  }
  return scope.serverId;
}
