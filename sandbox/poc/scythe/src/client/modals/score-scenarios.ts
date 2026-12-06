import { BOARD_HEXES, FACTORY_HEX_ID } from "#engine/data/board.ts";
import type { ScoreInputs } from "#engine/rules/scoring.ts";
import type { StructureBonusId } from "#engine/types/effects.ts";

export const SCORE_FIELDS = {
  popularity: "Popularity",
  coins: "Coins",
  stars: "Stars",
  otherTerritories: "Other territories",
  resources: "Resources",
  bonusMatches: "Bonus matches",
} as const;
export type ScoreField = keyof typeof SCORE_FIELDS;
export type ScoreDraft = Partial<Record<ScoreField, string | undefined>>;
export const fieldNames = [
  "popularity",
  "coins",
  "stars",
  "otherTerritories",
  "resources",
  "bonusMatches",
] as const satisfies readonly ScoreField[];
const MAX_BONUS: Record<StructureBonusId, number> = {
  adjacent_tunnels: BOARD_HEXES.filter((h) => h.isTunnel).length,
  adjacent_lakes: BOARD_HEXES.filter((h) => h.terrain === "lake").length,
  adjacent_encounters: BOARD_HEXES.filter((h) => h.startsWithEncounter).length,
  on_farms_tundras: 4,
  on_tunnels: 4,
  inline_structures: 4,
};
const MAX_TERRITORIES = BOARD_HEXES.filter(
  (h) => h.terrain !== "home" && h.id !== FACTORY_HEX_ID,
).length;
export function fieldLimit(
  field: ScoreField,
  bonus: StructureBonusId,
): number | undefined {
  return {
    popularity: 18,
    coins: undefined,
    stars: 6,
    otherTerritories: MAX_TERRITORIES,
    resources: undefined,
    bonusMatches: MAX_BONUS[bonus],
  }[field];
}
export function fieldValue(
  raw: string,
  max: number | undefined,
): number | null {
  const n = Number(raw);
  return raw.trim() !== "" &&
    Number.isSafeInteger(n) &&
    n >= 0 &&
    (max === undefined || n <= max)
    ? n
    : null;
}
export function scenarioInputs(
  actual: ScoreInputs,
  draft: ScoreDraft,
  controlsFactory: boolean,
  bonus: StructureBonusId,
): ScoreInputs | null {
  const result = { ...actual, controlsFactory };
  for (const field of fieldNames) {
    const raw = draft[field];
    if (raw === undefined) continue;
    const num = fieldValue(raw, fieldLimit(field, bonus));
    if (num === null) return null;
    result[field] = num;
  }
  return result;
}
