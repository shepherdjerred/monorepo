import type { Database } from "bun:sqlite";
import type {
  TownDetail,
  TownResponse,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import { loadSkinHashLookup } from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import { parseNumberRecordJson } from "@shepherdjerred/storm-stats/server/schema.ts";
import { loadTownVisits } from "./visits.ts";
import {
  loadSettlements,
  type MemberRow,
  type ShownSettlement,
} from "./settlements.ts";

const NEIGHBOURS = 4;
/** Distances are this coarse, so they don't pin down where a town is. */
const BLOCK_ROUNDING = 100;

/** The exact name, or else the only one that differs just in capitals. */
function named(
  settlements: readonly ShownSettlement[],
  name: string,
): ShownSettlement | undefined {
  const exact = settlements.find(({ summary }) => summary.name === name);
  if (exact !== undefined) return exact;
  const lower = name.toLowerCase();
  const close = settlements.filter(
    ({ summary }) => summary.name.toLowerCase() === lower,
  );
  return close.length === 1 ? close[0] : undefined;
}

function neighbours(
  settlements: readonly ShownSettlement[],
  { stored: here }: ShownSettlement,
): TownDetail["neighbours"] {
  if (here.homeX === null || here.homeZ === null) return [];
  const { homeWorld, homeX, homeZ } = here;
  return settlements
    .flatMap(({ stored, summary }) =>
      stored === here ||
      stored.homeWorld !== homeWorld ||
      stored.homeX === null ||
      stored.homeZ === null
        ? []
        : [
            {
              name: summary.name,
              kind: summary.kind,
              distance: Math.hypot(stored.homeX - homeX, stored.homeZ - homeZ),
            },
          ],
    )
    .toSorted((a, b) => a.distance - b.distance || a.name.localeCompare(b.name))
    .slice(0, NEIGHBOURS)
    .map(({ name, kind, distance }) => ({
      name,
      kind,
      blocks: Math.round(distance / BLOCK_ROUNDING) * BLOCK_ROUNDING,
    }));
}

function skillTotals(residents: readonly MemberRow[]): TownDetail["skills"] {
  const totals = new Map<string, number>();
  for (const row of residents) {
    const skills = parseNumberRecordJson(row.skills_json);
    for (const [skill, levels] of Object.entries(skills))
      totals.set(skill, (totals.get(skill) ?? 0) + levels);
  }
  return [...totals]
    .flatMap(([skill, levels]) => (levels > 0 ? [{ skill, levels }] : []))
    .toSorted((a, b) => b.levels - a.levels || a.skill.localeCompare(b.skill));
}

export function loadTown(db: Database, name: string): TownResponse {
  const settlements = loadSettlements(db);
  const found = named(settlements, name);
  if (found === undefined) return { town: null };
  const skinHashOf = loadSkinHashLookup(db);
  const { stored, summary, roster, residents } = found;
  return {
    town: {
      ...summary,
      governorLevel: stored.governorLevel,
      treasury: stored.treasury,
      stargates: stored.stargates,
      leases: stored.activeLeases,
      roster: roster.map((row) => ({
        uuid: row.uuid,
        name: row.name,
        skinHash: skinHashOf(row.uuid),
        skillPower: row.power_level,
        crystals: row.crystals,
      })),
      skills: skillTotals(residents),
      neighbours: neighbours(settlements, found),
      visits: loadTownVisits(db, summary),
    },
  };
}
