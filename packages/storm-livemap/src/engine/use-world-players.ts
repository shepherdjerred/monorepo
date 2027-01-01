import { useQueries } from "@tanstack/react-query";
import { z } from "zod";
import type {
  EngineSnapshot,
  OnlinePlayer,
} from "#src/engine/livemap-contract.ts";

const REFRESH_MS = 10_000;

/** Gives the UUIDs of the players in one world. */
export type ReadPlayersIn = (
  mapId: string,
  signal: AbortSignal,
) => Promise<readonly string[]>;

const PlayersFileSchema = z.object({
  players: z.array(z.object({ uuid: z.string().min(1), foreign: z.boolean() })),
});

/**
 * Reads the file BlueMap itself reads when a world is open, so it leaves out
 * the same hidden players. Every world's file lists everyone online and marks
 * those who are elsewhere.
 */
export const readPlayersIn: ReadPlayersIn = async (mapId, signal) => {
  const response = await fetch(
    `./maps/${encodeURIComponent(mapId)}/live/players.json`,
    { signal, cache: "no-cache" },
  );
  if (!response.ok) {
    throw new Error(`Players request failed: ${String(response.status)}`);
  }
  const { players } = PlayersFileSchema.parse(await response.json());
  return players.filter(({ foreign }) => !foreign).map(({ uuid }) => uuid);
};

export type WorldPlayers = {
  /** Everyone online, with the world they are in where that is known. */
  readonly players: readonly OnlinePlayer[];
  /** Has no entry for a world whose players couldn't be read. */
  readonly counts: ReadonlyMap<string, number>;
};

/**
 * BlueMap says who is online but only places the players of the open world. The
 * other worlds' own players files place the rest. They are read only while the
 * page is visible.
 */
export function useWorldPlayers(
  read: ReadPlayersIn,
  { maps, activeMapId, players }: EngineSnapshot,
): WorldPlayers {
  const others = maps.filter(({ id }) => id !== activeMapId);
  const results = useQueries({
    queries: others.map(({ id }) => ({
      queryKey: ["storm-livemap", "world-players", id],
      queryFn: ({ signal }: { readonly signal: AbortSignal }) =>
        read(id, signal),
      refetchInterval: REFRESH_MS,
      staleTime: REFRESH_MS,
      retry: false,
    })),
  });

  const counts = new Map<string, number>();
  const worldOf = new Map<string, string>();
  for (const [index, { id }] of others.entries()) {
    const result = results[index];
    // After a failed refresh the last answer is still there, but out of date.
    if (result?.isSuccess !== true) {
      continue;
    }
    counts.set(id, result.data.length);
    for (const uuid of result.data) {
      worldOf.set(uuid, id);
    }
  }
  if (activeMapId !== null) {
    counts.set(activeMapId, players.filter(({ foreign }) => !foreign).length);
  }
  return {
    counts,
    players: players.map((player) =>
      player.foreign
        ? { ...player, mapId: worldOf.get(player.uuid) ?? null }
        : player,
    ),
  };
}
