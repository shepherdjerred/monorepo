import {
  BOARD_HEXES,
  getHexDef,
  getHexPolygonPoints,
} from "#engine/data/board.ts";
import type { ReachableDestination } from "#engine/rules/movement.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import {
  reachableForDraft,
  visibleBoardAtDraft,
  type BoardDecision,
} from "./board-decisions.ts";

/** Unused starting spaces become part of the board only while they matter to play. */
export function boardFootprint(
  board: Pick<ViewerGameState, "units" | "resources"> & {
    readonly players: readonly Pick<
      ViewerGameState["players"][number],
      "faction"
    >[];
  },
  reachable: ReadonlyMap<string, ReachableDestination>,
) {
  const factions = new Set(board.players.map((p) => p.faction));
  const occupied = new Set(Object.values(board.units).map((u) => u.location));
  for (const resource of Object.values(board.resources))
    occupied.add(resource.hexId);
  return new Set(
    BOARD_HEXES.filter(
      (h) =>
        h.homeFaction === null ||
        factions.has(h.homeFaction) ||
        occupied.has(h.id) ||
        reachable.has(h.id),
    ).map((hex) => hex.id),
  );
}

const footprints = new WeakMap<BoardDecision, ReadonlySet<string>>();
export function draftFootprint(input: BoardDecision) {
  const cached = footprints.get(input);
  if (cached) return cached;
  const visible = boardFootprint(
    visibleBoardAtDraft(input),
    reachableForDraft(input),
  );
  footprints.set(input, visible);
  return visible;
}

export function destinationColor(dest: ReachableDestination) {
  if (dest.triggersCombat) return "#ff6454";
  if (dest.retreatsEnemyWorkers > 0) return "#f39c12";
  const hex = getHexDef(dest.hexId);
  return hex.isTunnel || hex.homeFaction !== null ? "#ffcf4f" : "#5ce07f";
}

export function* outerEdges(visible: ReadonlySet<string>) {
  const directions = ["E", "SE", "SW", "W", "NW", "NE"] as const;
  for (const hex of BOARD_HEXES) {
    if (!visible.has(hex.id)) continue;
    const points = getHexPolygonPoints(hex.id);
    for (const [i, dir] of directions.entries()) {
      const neighbor = hex.neighbors[dir];
      if (neighbor !== undefined && visible.has(neighbor)) continue;
      const a = points[i],
        b = points[(i + 1) % 6];
      if (a && b) yield [a, b] as const;
    }
  }
}
