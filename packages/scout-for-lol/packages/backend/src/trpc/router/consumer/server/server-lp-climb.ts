import { loadLpChanges } from "#src/league/model/lp-changes.ts";
import type { ServerPlayer } from "#src/trpc/router/consumer/server/server-people.ts";

/**
 * Solo/Duo LP gained since `sinceMs`, per player id, summed over the player's
 * accounts. A game whose change is unknown (placements, a new season) adds
 * nothing, never an estimate.
 */
export async function loadWeeklyLpClimbs(
  players: ServerPlayer[],
  sinceMs: number,
): Promise<Map<number, number>> {
  const ownerByPuuid = new Map(
    players.flatMap((player) =>
      player.accounts.map((account) => [account.puuid, player.id] as const),
    ),
  );
  const games = await loadLpChanges({
    puuids: [...ownerByPuuid.keys()],
    queues: ["solo"],
    from: new Date(sinceMs),
  });
  const climbs = new Map<number, number>();
  for (const { puuid, lpChange } of games) {
    const playerId = ownerByPuuid.get(puuid);
    if (playerId === undefined || lpChange === null) continue;
    climbs.set(playerId, (climbs.get(playerId) ?? 0) + lpChange);
  }
  return climbs;
}
