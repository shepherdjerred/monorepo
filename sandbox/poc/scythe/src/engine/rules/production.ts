import { getHexDef } from "#engine/data/board.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type { CanonicalGameState, TerrainId } from "#engine/types/state.ts";

export const TERRAIN_OUTPUT: Partial<
  Record<TerrainId, ResourceType | "worker">
> = {
  village: "worker",
  farm: "food",
  forest: "wood",
  mountain: "metal",
  tundra: "oil",
};

type ProductionBoard = Pick<
  CanonicalGameState,
  "units" | "structures" | "config"
>;

export function productionMill(
  board: ProductionBoard,
  seat: number,
): string | null {
  const site =
    Object.values(board.structures).find(
      (s) => s.ownerSeat === seat && s.kind === "mill",
    )?.location ?? null;
  if (site === null || board.config.matRulesVersion === 1) return site;
  return Object.values(board.units).some(
    (u) => u.location === site && u.ownerSeat !== seat,
  )
    ? null
    : site;
}
export function quoteProduction(
  board: ProductionBoard,
  seat: number,
  hexIds: readonly string[],
  useMill = true,
) {
  const workers = Object.values(board.units).filter(
    (unit) =>
      unit.ownerSeat === seat &&
      unit.kind === "worker" &&
      unit.location !== null,
  );
  const cost = {
    power: Number(workers.length >= 4),
    popularity: Number(workers.length >= 6),
    coins: Number(workers.length >= 8),
  };
  let reserve = 8 - workers.length;
  const mill = productionMill(board, seat);
  const legacy = board.config.matRulesVersion === 1;
  const normalSites = legacy ? hexIds : hexIds.filter((id) => id !== mill);
  const sites = normalSites.map((hexId) => ({
    hexId,
    amount: workers.filter((w) => w.location === hexId).length,
    mill: false,
  }));
  if (mill !== null && (legacy || useMill)) {
    const extraWorkers = legacy
      ? 0
      : workers.filter((w) => w.location === mill).length;
    sites.push({ hexId: mill, amount: 1 + extraWorkers, mill: true });
  }
  const output = sites.flatMap((site) => {
    const kind = TERRAIN_OUTPUT[getHexDef(site.hexId).terrain];
    if (kind === undefined) return [];
    const amount =
      kind === "worker" ? Math.min(site.amount, reserve) : site.amount;
    if (kind === "worker") reserve -= amount;
    return [{ ...site, amount, kind }];
  });
  return { cost, output };
}
