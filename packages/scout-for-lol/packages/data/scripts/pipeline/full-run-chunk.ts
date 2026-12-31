// Chunk loading, execution, ledger aggregation, and run-report construction
// for pipeline/full-run.ts.

import { mkdir } from "node:fs/promises";
import { ChampionIdSchema } from "#src/model/core/identifiers.ts";
import type { Lane } from "#src/model/riot/lane.ts";
import type {
  FailedUnit,
  StoredUnit,
} from "#src/tips/output/champion-output.ts";
import { TIP_PROMPT_VERSION } from "#src/tips/prompt.ts";
import type { GlossaryEntry, GlossaryId } from "#src/tips/schema.ts";
import { escalateCombos, generateCombos } from "./combos.ts";
import { checkUnit } from "./draft.ts";
import { generatePass } from "./generate.ts";
import type { Context, UnitState } from "./state.ts";
import { triage } from "./triage.ts";
import { loadUnit } from "./units.ts";

export type PlannedUnit = {
  lane: Lane;
  championIds: number[];
  games: number;
};

export type FullRunChunk = {
  index: number;
  unitIds: string[];
  stored: StoredUnit[];
  failed: { unitId: string; reason: string }[];
  glossary: GlossaryEntry[];
  spend: Record<string, { usd: number }>;
  stats: Record<string, Record<string, number>>;
};

export async function loadChunkUnits(
  ctx: Context,
  slice: readonly PlannedUnit[],
  done: ReadonlySet<string>,
): Promise<{
  units: UnitState[];
  failed: FullRunChunk["failed"];
  ids: string[];
}> {
  const units: UnitState[] = [];
  const failed: FullRunChunk["failed"] = [];
  const ids: string[] = [];
  for (const unit of slice) {
    try {
      const loaded = await loadUnit({
        wiki: ctx.wiki,
        lane: unit.lane,
        championIds: unit.championIds.map((id) => ChampionIdSchema.parse(id)),
        model: ctx.generator,
        earlier: [],
      });
      ids.push(loaded.id);
      if (!done.has(loaded.id)) {
        units.push(loaded);
      }
    } catch (error: unknown) {
      failed.push({
        unitId: `${unit.lane}:${unit.championIds.join("-")}`,
        reason: error instanceof Error ? error.message : String(error),
      });
    }
  }
  return { units, failed, ids };
}

function collectGlossaryAdditions(
  ctx: Context,
  working: readonly UnitState[],
  known: ReadonlyMap<GlossaryId, GlossaryEntry>,
): GlossaryEntry[] {
  const proposed = new Map<GlossaryId, GlossaryEntry>();
  for (const unit of working) {
    const entries = checkUnit(ctx, unit).result?.glossaryAdditions ?? [];
    for (const entry of entries) {
      if (!known.has(entry.id) && !proposed.has(entry.id)) {
        proposed.set(entry.id, entry);
      }
    }
  }
  return [...proposed.values()];
}

export async function executeChunk(options: {
  ctx: Context;
  chunkIndex: number;
  checkpointsDir: string;
  ids: string[];
  units: UnitState[];
  failed: FullRunChunk["failed"];
  known: ReadonlyMap<GlossaryId, GlossaryEntry>;
  toStoredUnit: (ctx: Context, unit: UnitState) => StoredUnit | undefined;
}): Promise<{
  chunk: FullRunChunk;
  results: StoredUnit[];
  additions: GlossaryEntry[];
}> {
  const { ctx, units, failed } = options;
  await generatePass(ctx, units);
  const working = units.filter((unit) => unit.origin !== "failed");
  for (const unit of units) {
    if (unit.origin === "failed") {
      failed.push({
        unitId: unit.id,
        reason: "generation failed after the retry",
      });
    }
  }
  const generals = working.filter((unit) => unit.groundings.length === 1);
  await generateCombos(ctx, generals);
  await escalateCombos(ctx, generals);
  await triage(ctx, working, "triage");
  const results = working.flatMap((unit) => {
    const result = options.toStoredUnit(ctx, unit);
    return result === undefined ? [] : [result];
  });
  const additions = collectGlossaryAdditions(ctx, working, options.known);
  const chunk: FullRunChunk = {
    index: options.chunkIndex,
    unitIds: options.ids,
    stored: results,
    failed,
    glossary: additions,
    spend: Object.fromEntries(
      [...ctx.ledger.spend].map(([pass, entry]) => [pass, { usd: entry.usd }]),
    ),
    stats: Object.fromEntries(ctx.ledger.stats),
  };
  await mkdir(options.checkpointsDir, { recursive: true });
  await Bun.write(
    `${options.checkpointsDir}/chunk-${options.chunkIndex.toString().padStart(3, "0")}.json`,
    JSON.stringify(chunk),
  );
  return { chunk, results, additions };
}

export function mergeLedgerTotals(
  ctx: Context,
  spend: Map<string, number>,
  stats: Map<string, Record<string, number>>,
): void {
  for (const [pass, entry] of ctx.ledger.spend) {
    spend.set(pass, (spend.get(pass) ?? 0) + entry.usd);
  }
  for (const [pass, entry] of ctx.ledger.stats) {
    const merged = stats.get(pass) ?? {};
    for (const [key, value] of Object.entries(entry)) {
      merged[key] = (merged[key] ?? 0) + value;
    }
    stats.set(pass, merged);
  }
}

const meanTips = (sets: readonly { tips: readonly unknown[] }[]): number =>
  sets.reduce((sum, set) => sum + set.tips.length, 0) /
  Math.max(1, sets.length);

export function buildFullRunReport(input: {
  model: string;
  capUsd: number;
  stopReason: string | undefined;
  plannedCount: number;
  doneCount: number;
  stored: readonly StoredUnit[];
  failedGenerationCount: number;
  output: { failed: FailedUnit[]; bytes: number; champions: number };
  spentUsd: number;
  spend: ReadonlyMap<string, number>;
  startedAt: number;
  glossaryCount: number;
  stats: ReadonlyMap<string, Record<string, number>>;
}): Record<string, unknown> {
  const tips = input.stored.flatMap((unit) =>
    unit.sets.flatMap((set) => set.tips),
  );
  const sets = input.stored.flatMap((unit) => unit.sets);
  return {
    generatedAt: new Date().toISOString(),
    model: input.model,
    promptVersion: TIP_PROMPT_VERSION,
    capUsd: input.capUsd,
    stopReason: input.stopReason ?? null,
    unitsPlanned: input.plannedCount,
    unitsDone: input.doneCount,
    unitsStored: input.stored.length,
    unitsFailedGeneration: input.failedGenerationCount,
    unitsFailedReferences: input.output.failed.length,
    failedReferenceExamples: input.output.failed.slice(0, 10),
    spentUsd: input.spentUsd,
    spendByStage: Object.fromEntries(input.spend),
    seconds: Math.round((Date.now() - input.startedAt) / 1000),
    sets: sets.length,
    tips: tips.length,
    tipsPerSet: tips.length / Math.max(1, sets.length),
    tipsPerGeneralSet: meanTips(
      sets.filter((set) => set.opponentKey === undefined),
    ),
    tipsPerMatchupSide: meanTips(
      sets.filter((set) => set.opponentKey !== undefined),
    ),
    hiddenTips: tips.filter((tip) => tip.hidden).length,
    combos: sets.reduce((sum, set) => sum + set.combos.length, 0),
    glossaryEntries: input.glossaryCount,
    championFiles: input.output.champions,
    outputBytes: input.output.bytes,
    stats: Object.fromEntries(input.stats),
  };
}
