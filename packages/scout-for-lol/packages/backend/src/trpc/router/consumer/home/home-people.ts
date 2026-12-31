import {
  comparePersonIds,
  type DiscordGuildId,
  type LeaguePuuid,
  type PersonId,
} from "@scout-for-lol/data";
import { groupPeople } from "#src/lib/player-profile/people.ts";
import {
  groupGamesByPuuid,
  personGames,
  ROSTER_FORM_GAMES,
  type RosterPlayerRow,
} from "#src/lib/player-profile/roster.ts";
import type { RosterGameRow } from "#src/reports/duckdb/consumer/pages/roster-lake-reads.ts";

/**
 * One person the viewer can see: every Player row joined by a shared Discord
 * link or PUUID, with their games merged across accounts and servers so a
 * multi-account or multi-server friend is counted once.
 */
export type HomePerson = {
  /** The lowest Player id among the person's rows; the stable identity. */
  playerId: PersonId;
  /** Every Player row of the person, in the viewer's servers. */
  playerIds: PersonId[];
  alias: string;
  isYou: boolean;
  guildIds: DiscordGuildId[];
  puuids: ReadonlySet<LeaguePuuid>;
  /** Newest first, one row per match. */
  games: RosterGameRow[];
  /**
   * Every game at or after this time is in `games`; older games may be
   * missing, so a run read through them can over-count. `null` when the
   * history is whole.
   */
  completeSinceMs: number | null;
};

/**
 * How far back one account's games are all held. The read keeps an account's
 * newest `ROSTER_FORM_GAMES` plus every game since `sinceMs`, so an account
 * with fewer games than that holds its whole history, and one with more is
 * whole back to the older of its oldest held game and `sinceMs`.
 */
export function accountCompleteSinceMs(
  games: readonly RosterGameRow[],
  sinceMs: number,
): number | null {
  if (games.length < ROSTER_FORM_GAMES) return null;
  const oldest = Math.min(...games.map((game) => game.game_creation_ms));
  return Math.min(oldest, sinceMs);
}

/**
 * A person's games are whole back to the newest of their accounts' limits:
 * past it, one account may have games the others' do not stand in for.
 */
function personCompleteSinceMs(
  puuids: ReadonlySet<string>,
  gamesByPuuid: ReadonlyMap<string, RosterGameRow[]>,
  sinceMs: number,
): number | null {
  const limits = [...puuids]
    .map((puuid) =>
      accountCompleteSinceMs(gamesByPuuid.get(puuid) ?? [], sinceMs),
    )
    .filter((limit) => limit !== null);
  return limits.length === 0 ? null : Math.max(...limits);
}

export function resolveHomePeople(input: {
  players: RosterPlayerRow[];
  games: readonly RosterGameRow[];
  /** The start of the window whose games the read kept in full. */
  sinceMs: number;
}): HomePerson[] {
  const byPuuid = groupGamesByPuuid(input.games);
  return groupPeople(input.players)
    .map((members) => {
      const sorted = members.toSorted((left, right) =>
        comparePersonIds(left.id, right.id),
      );
      const primary = sorted[0];
      if (primary === undefined) throw new Error("A person has no player");
      const puuids = new Set(
        members.flatMap((member) =>
          member.accounts.map((account) => account.puuid),
        ),
      );
      return {
        playerId: primary.id,
        playerIds: sorted.map((member) => member.id),
        alias: primary.alias,
        isYou: members.some((member) => member.isViewer),
        guildIds: [
          ...new Set(
            sorted.flatMap((member) =>
              member.serverId === null ? [] : [member.serverId],
            ),
          ),
        ].toSorted(),
        puuids,
        games: personGames(puuids, byPuuid),
        completeSinceMs: personCompleteSinceMs(puuids, byPuuid, input.sinceMs),
      };
    })
    .toSorted((left, right) => comparePersonIds(left.playerId, right.playerId));
}
