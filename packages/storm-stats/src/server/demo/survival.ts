/** Made-up Settlement and Rustworks runs with their survival details. */
import type { IngestEvent } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { HOUR_MS, MINUTE_MS } from "@shepherdjerred/storm-stats/server/time.ts";
import { DEMO_PLAYERS, deterministicUuid, playerUuidFor } from "./profiles.ts";

/** Arena, round, ending, districts in order, and how each of two died. */
const RUNS = [
  ["settlement", 14, "fallen", ["wharf", "market"], "zombie", "creeper"],
  ["settlement", 9, "left", ["wharf"], "skeleton", "zombie"],
  ["settlement", 11, "fallen", ["market", "wharf"], "zombie", "unknown"],
  ["settlement", 6, "fallen", ["wharf"], "creeper", "zombie"],
  ["settlement", 17, "fallen", ["wharf", "market"], "skeleton", "zombie"],
  ["rustworks", 8, "left", [], "zombie", "zombie"],
] as const;

export function buildDemoSurvivalRuns(
  nowMs: number,
  nextEventId: () => string,
): IngestEvent[] {
  return RUNS.map(([arenaId, round, ending, districts, ...causes], index) => {
    const endedAt = new Date(nowMs - (index * 20 + 3) * HOUR_MS).toISOString();
    return {
      type: "arena_run_completed",
      eventId: nextEventId(),
      occurredAt: endedAt,
      runId: deterministicUuid("a0000002", index + 1),
      arenaId,
      mode: "survival",
      startedAt: new Date(Date.parse(endedAt) - 25 * MINUTE_MS).toISOString(),
      endedAt,
      wavesCleared: round,
      victory: false,
      ominousTier: 0,
      players: causes.map((cause, seat) => {
        const player = DEMO_PLAYERS[1 + ((index + seat) % 6)];
        if (player === undefined) throw new Error("Too few demo players");
        return {
          uuid: playerUuidFor(player.index),
          name: player.name,
          arenaClass: "medic",
          kills: 10 + round * 3,
          deaths: 1,
          crystalsEarned: 40,
          vaultsClaimed: 0,
          survivalXp: round * 30,
          emeraldsEarned: round * 6,
          survival: {
            roundReached: round,
            emeraldsSpent: {
              districts: 8 + round,
              boxes: 5 + round * 2,
              food: 4,
            },
            districtsOpened: districts.length,
            boxPulls: 2,
            upgrades: { augments: 1, nodes: 2, boons: 1, talents: 1 },
            deathCauses: { [cause]: 1 },
          },
        };
      }),
      survival: { ending, districtsOpened: [...districts] },
    };
  });
}
