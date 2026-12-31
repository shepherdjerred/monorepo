// The first full run: pass 1 with Sonnet (tips-4, batch and cache, the one
// retry) over the plan's whole unit list, most-played first; combos for the
// general sets (empty by default, validated, each one checked); Decisions
// triage of every tip, recording p(wrong) and hiding only a tip that is both
// very likely wrong (>= 0.85) and asserts an interaction. No escalation, no
// repair. Output: one JSON file per champion under src/tips/generated/champions
// with an index, the glossary, and a run report.
//
// Every chunk of units is checkpointed to .tips-cache/full-run/ before the
// next starts, and a rerun resumes after the last finished chunk. The whole
// run is held to --max-cost-usd (batches and Decisions together); after the
// first 10% of the units, and after every chunk, it stops and reports rather
// than trim quality if the projected total will not fit.
//
//   pipeline/full-run.ts --max-cost-usd 95 [--chunk 300] [--limit N] [--out <dir>]

import { mkdir, readdir, rm } from "node:fs/promises";
import { parseArgs } from "node:util";
import { format } from "oxfmt";
import { z } from "zod";
import { currentLanePriors } from "#src/lane-priors/current.ts";
import { latestVersion } from "#src/data-dragon/version.ts";
import { ChampionIdSchema } from "#src/model/core/identifiers.ts";
import { getChampionById } from "#src/model/riot/champion-registry.ts";
import {
  type FailedUnit,
  type StoredUnit,
  buildChampionFiles,
  buildIndex,
} from "#src/tips/output/champion-output.ts";
import {
  CHAMPION_TIPS_INDEX_PATH,
  championTipsPath,
} from "#src/tips/output/champion-tips.ts";
import { ComboSchema } from "#src/tips/combos/combo-schema.ts";
import { comboCites } from "#src/tips/combos/combos.ts";
import {
  CURRENT_GROUNDING_VERSION,
  computeTipInputHash,
} from "#src/tips/input-hash.ts";
import { GenerationBudget, TipBudgetExceededError } from "#src/tips/model.ts";
import { planTips } from "#src/tips/plan.ts";
import { lanePriorTipPlanSource } from "#src/tips/plan-sources.ts";
import { TIP_PROMPT_VERSION } from "#src/tips/prompt.ts";
import { loadFactIndex } from "#src/tips/output/refs.ts";
import {
  CiteSchema,
  type GlossaryEntry,
  GlossaryEntrySchema,
  type GlossaryId,
} from "#src/tips/schema.ts";
import { ALL_TIPS, selectWork } from "#src/tips/select.ts";
import { createTipStore } from "#src/tips/store.ts";
import { EVAL_RAW_DIRECTORY } from "#src/tips/eval/raw-directory.ts";
import { createContext } from "./context.ts";
import { checkUnit } from "./draft.ts";
import {
  type PlannedUnit,
  buildFullRunReport,
  executeChunk,
  loadChunkUnits,
  mergeLedgerTotals,
} from "./full-run-chunk.ts";
import { type Context, Ledger, type UnitState, liveTips } from "./state.ts";
import { asksAboutInteraction } from "./triage.ts";

let GENERATED = `${import.meta.dir}/../../src/tips/generated`;
let CHECKPOINTS = `${import.meta.dir}/../../.tips-cache/full-run`;
let REPORT_PATH = `${EVAL_RAW_DIRECTORY}/full-run-report.json`;
/** A tip this likely wrong that also asserts an interaction is hidden; everything else ships. */
const HIDE_AT = 0.85;
/** Room kept under the cap for the Decisions API, which the batch budget does not see. */
const DECISIONS_ALLOWANCE_USD = 2;

export const StoredUnitSchema = z.object({
  id: z.string(),
  lane: z.enum(["top", "jungle", "middle", "adc", "support"]),
  inputHash: z.string(),
  sets: z.array(
    z.object({
      subjectKey: z.string(),
      opponentKey: z.string().optional(),
      tips: z.array(
        z.object({
          id: z.string(),
          text: z.string(),
          cites: z.array(CiteSchema),
          pWrong: z.number(),
          hidden: z.boolean(),
        }),
      ),
      combos: z.array(
        z.object({ combo: ComboSchema, cites: z.array(CiteSchema) }),
      ),
      comboRefs: z
        .array(
          z.object({
            comboId: z.string(),
            note: z.string(),
            cites: z.array(CiteSchema),
          }),
        )
        .optional(),
    }),
  ),
});

/** Where `refs-only.ts` checkpoints the combo references a later pass chose for the matchup sides. */
export const REFS_CHECKPOINTS = `${import.meta.dir}/../../.tips-cache/full-run-refs`;

const RefsCheckpointSchema = z.object({
  units: z.array(
    z.object({
      unitId: z.string(),
      sets: z.array(
        z.object({
          subjectKey: z.string(),
          comboRefs: z.array(
            z.object({
              comboId: z.string(),
              note: z.string(),
              cites: z.array(CiteSchema),
            }),
          ),
        }),
      ),
    }),
  ),
});

/** Put the checkpointed combo references onto the stored matchup sides, so every write of the output keeps them. */
export async function applyRefs(stored: StoredUnit[]): Promise<number> {
  const byUnit = new Map(stored.map((unit) => [unit.id, unit]));
  let applied = 0;
  for (const name of (
    await readdir(REFS_CHECKPOINTS).catch(() => [])
  ).toSorted()) {
    const checkpoint = RefsCheckpointSchema.parse(
      await Bun.file(`${REFS_CHECKPOINTS}/${name}`).json(),
    );
    for (const entry of checkpoint.units) {
      const unit = byUnit.get(entry.unitId);
      for (const side of entry.sets) {
        const set = unit?.sets.find(
          (candidate) =>
            candidate.opponentKey !== undefined &&
            candidate.subjectKey === side.subjectKey,
        );
        if (set !== undefined) {
          set.comboRefs = side.comboRefs;
          applied += side.comboRefs.length > 0 ? 1 : 0;
        }
      }
    }
  }
  return applied;
}

const ChunkSchema = z.object({
  index: z.number().int(),
  unitIds: z.array(z.string()),
  stored: z.array(StoredUnitSchema),
  /** Units whose generation failed twice or whose champion has no facts. */
  failed: z.array(z.object({ unitId: z.string(), reason: z.string() })),
  glossary: z.array(GlossaryEntrySchema),
  spend: z.record(z.string(), z.object({ usd: z.number() })),
  stats: z.record(z.string(), z.record(z.string(), z.number())),
});
type Chunk = z.infer<typeof ChunkSchema>;

function plannedUnits(): PlannedUnit[] {
  const source = lanePriorTipPlanSource(currentLanePriors);
  const work = selectWork(planTips(source), source, ALL_TIPS);
  return [
    ...work.general.map((entry) => ({
      lane: entry.lane,
      championIds: [Number(entry.championId)],
      games: entry.games,
    })),
    ...work.matchups.map((unit) => ({
      lane: unit.lane,
      championIds: unit.championIds.map(Number),
      games: unit.games,
    })),
  ].toSorted((left, right) => right.games - left.games);
}

const formatJson = async (path: string, value: unknown): Promise<string> => {
  const result = await format(path, JSON.stringify(value), {
    printWidth: 80,
    sortPackageJson: false,
  });
  if (result.errors.length > 0) {
    throw new Error(
      `oxfmt failed for ${path}: ${result.errors.map((error) => error.message).join("; ")}`,
    );
  }
  return result.code;
};

export async function readChunks(): Promise<Chunk[]> {
  const names = await readdir(CHECKPOINTS).catch(() => []);
  const chunks: Chunk[] = [];
  for (const name of names
    .filter((entry) => entry.endsWith(".json"))
    .toSorted()) {
    chunks.push(
      ChunkSchema.parse(await Bun.file(`${CHECKPOINTS}/${name}`).json()),
    );
  }
  return chunks;
}

/** What a unit kept, with the validators' own cites and the Decisions score of every tip. */
export function toStored(
  ctx: Context,
  unit: UnitState,
): StoredUnit | undefined {
  const checked = checkUnit(ctx, unit);
  const result = checked.result;
  if (result === undefined) {
    return undefined;
  }
  const normalised =
    "set" in result
      ? [result.set.tips]
      : [result.forward.tips, result.reverse.tips];
  const sets: StoredUnit["sets"] = [];
  for (const [index, set] of unit.sets.entries()) {
    const tips = liveTips(set);
    const cited = normalised[index] ?? [];
    if (cited.length !== tips.length) {
      throw new Error(
        `unit ${unit.id} lost tips between the draft and its check`,
      );
    }
    sets.push({
      subjectKey: set.subject.key,
      opponentKey: set.opponent?.key,
      tips: tips.map((tip, position) => {
        const pWrong = tip.decision?.pWrong ?? 0;
        return {
          id: `${unit.lane}:${set.subject.key}:${set.opponent?.key ?? "general"}:${position.toString()}`,
          text: tip.text,
          cites: cited[position]?.cites ?? [],
          pWrong,
          hidden: pWrong >= HIDE_AT && asksAboutInteraction(tip.text),
        };
      }),
      combos: set.combos
        .filter((entry) => entry.status === "live")
        .map((entry, position) => ({
          // The id a page sees: stable by lane, champion and position, with no model prefix.
          combo: {
            ...entry.combo,
            id: `${unit.lane}:${set.subject.key}:combo:${position.toString()}`,
          },
          cites: comboCites(entry.combo, set.subject),
        })),
    });
  }
  const first = unit.groundings[0];
  const second = unit.groundings[1];
  if (first === undefined) {
    throw new Error("a unit has no champion");
  }
  return {
    id: unit.id,
    lane: unit.lane,
    inputHash: computeTipInputHash(
      TIP_PROMPT_VERSION,
      second === undefined
        ? { kind: "general", lane: unit.lane, championIds: [first.championId] }
        : {
            kind: "matchup",
            lane: unit.lane,
            championIds: [first.championId, second.championId],
          },
      unit.groundings,
      { wiki: unit.pages, groundingVersion: CURRENT_GROUNDING_VERSION },
    ),
    sets,
  };
}

export async function writeOutputs(
  stored: readonly StoredUnit[],
  glossary: ReadonlyMap<GlossaryId, GlossaryEntry>,
  meta: { patch: string; model: string; promptVersion: string },
): Promise<{ failed: FailedUnit[]; bytes: number; champions: number }> {
  const index = await loadFactIndex([...glossary.keys()]);
  const { files, failed } = buildChampionFiles(stored, meta, {
    index,
    glossary,
    championKeyOf: (id) => getChampionById(ChampionIdSchema.parse(id))?.key,
  });
  const bytes = new Map<string, number>();
  await mkdir(`${GENERATED}/champions`, { recursive: true });
  for (const [key, file] of files) {
    const text = await formatJson(
      `${GENERATED}/${championTipsPath(key)}`,
      file,
    );
    await Bun.write(`${GENERATED}/${championTipsPath(key)}`, text);
    bytes.set(key, new TextEncoder().encode(text).length);
  }
  for (const name of await readdir(`${GENERATED}/champions`)) {
    if (!files.has(name.replace(/\.json$/u, ""))) {
      await rm(`${GENERATED}/champions/${name}`);
    }
  }
  await Bun.write(
    `${GENERATED}/${CHAMPION_TIPS_INDEX_PATH}`,
    await formatJson(
      `${GENERATED}/${CHAMPION_TIPS_INDEX_PATH}`,
      buildIndex(files, bytes, meta),
    ),
  );
  return {
    failed,
    bytes: [...bytes.values()].reduce((sum, value) => sum + value, 0),
    champions: files.size,
  };
}

function restorePriorState(prior: readonly Chunk[]): {
  done: Set<string>;
  stored: StoredUnit[];
  failedGeneration: Chunk["failed"];
  spend: Map<string, number>;
} {
  const spend = new Map<string, number>();
  for (const chunk of prior) {
    for (const [pass, entry] of Object.entries(chunk.spend)) {
      spend.set(pass, (spend.get(pass) ?? 0) + entry.usd);
    }
  }
  return {
    done: new Set(prior.flatMap((chunk) => chunk.unitIds)),
    stored: prior.flatMap((chunk) => chunk.stored),
    failedGeneration: prior.flatMap((chunk) => chunk.failed),
    spend,
  };
}

function seedGlossary(
  initial: ReadonlyMap<GlossaryId, GlossaryEntry>,
  prior: readonly Chunk[],
): Map<GlossaryId, GlossaryEntry> {
  const known = new Map(initial);
  for (const chunk of prior) {
    for (const entry of chunk.glossary) {
      if (!known.has(entry.id)) {
        known.set(entry.id, entry);
      }
    }
  }
  return known;
}

function mergeGlossaryAdditions(
  known: Map<GlossaryId, GlossaryEntry>,
  additions: readonly GlossaryEntry[],
  ctx: Context,
): void {
  for (const entry of additions) {
    if (!known.has(entry.id)) {
      known.set(entry.id, entry);
    }
  }
  ctx.glossary = new Map(known);
  ctx.env.glossary = ctx.glossary;
}

function projectionStopReason(
  doneCount: number,
  plannedCount: number,
  spentUsd: number,
  capUsd: number,
): string | undefined {
  const projected = (spentUsd / Math.max(1, doneCount)) * plannedCount;
  console.log(
    `${doneCount.toString()} of ${plannedCount.toString()} units, $${spentUsd.toFixed(2)} spent, projected $${projected.toFixed(2)}`,
  );
  if (doneCount >= plannedCount * 0.1 && projected > capUsd) {
    return `projected spend $${projected.toFixed(2)} will not fit under $${capUsd.toString()} after ${doneCount.toString()} units`;
  }
  return undefined;
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      "max-cost-usd": { type: "string" },
      chunk: { type: "string", default: "300" },
      limit: { type: "string" },
      out: { type: "string" },
    },
    strict: true,
  });
  if (values.out !== undefined) {
    GENERATED = values.out;
    CHECKPOINTS = `${values.out}/.checkpoints`;
    REPORT_PATH = `${values.out}/run-report.json`;
  }
  const cap = Number(values["max-cost-usd"]);
  const chunkSize = Number(values.chunk);
  const all = plannedUnits();
  const planned =
    values.limit === undefined ? all : all.slice(0, Number(values.limit));
  console.log(
    `${planned.length.toString()} units planned (${all.length.toString()} in the plan)`,
  );

  const prior = await readChunks();
  const { done, stored, failedGeneration, spend } = restorePriorState(prior);
  await applyRefs(stored);
  const stats = new Map<string, Record<string, number>>();
  const total = (): number =>
    [...spend.values()].reduce((sum, value) => sum + value, 0);

  const glossaryStore = createTipStore({
    directory: GENERATED,
    format: formatJson,
  });
  const known = seedGlossary(await glossaryStore.glossary(), prior);
  const ctx = await createContext({
    maxCostUsd: Math.max(0.5, cap - total()),
    maxSearches: 0,
    maxFillPasses: 0,
  });
  ctx.glossary = known;
  ctx.env.glossary = known;
  const meta = {
    patch: latestVersion,
    model: ctx.generator,
    promptVersion: TIP_PROMPT_VERSION,
  };
  const startedAt = Date.now();
  let chunkIndex = prior.length;
  let stopReason: string | undefined;

  for (
    let from = 0;
    from < planned.length && stopReason === undefined;
    from += chunkSize
  ) {
    const { units, failed, ids } = await loadChunkUnits(
      ctx,
      planned.slice(from, from + chunkSize),
      done,
    );
    if (units.length === 0) {
      continue;
    }
    ctx.budget = new GenerationBudget(
      Math.max(0.5, cap - total() - DECISIONS_ALLOWANCE_USD),
    );
    ctx.ledger = new Ledger();
    console.log(
      `chunk ${(chunkIndex + 1).toString()}: ${units.length.toString()} units, $${total().toFixed(2)} spent`,
    );
    try {
      const { results, additions } = await executeChunk({
        ctx,
        chunkIndex,
        checkpointsDir: CHECKPOINTS,
        ids,
        units,
        failed,
        known,
        toStoredUnit: toStored,
      });
      chunkIndex += 1;
      for (const id of ids) {
        done.add(id);
      }
      stored.push(...results);
      failedGeneration.push(...failed);
      mergeLedgerTotals(ctx, spend, stats);
      mergeGlossaryAdditions(known, additions, ctx);
      await glossaryStore.addGlossaryEntries(additions);
      await glossaryStore.flush();
      await writeOutputs(stored, known, meta);
    } catch (error: unknown) {
      if (error instanceof TipBudgetExceededError) {
        stopReason = `the budget has no room for the next chunk: ${error.message}`;
        break;
      }
      throw error;
    }
    stopReason = projectionStopReason(done.size, planned.length, total(), cap);
  }

  const output = await writeOutputs(stored, known, meta);
  const report = buildFullRunReport({
    model: ctx.generator,
    capUsd: cap,
    stopReason,
    plannedCount: planned.length,
    doneCount: done.size,
    stored,
    failedGenerationCount: failedGeneration.length,
    output,
    spentUsd: total(),
    spend,
    startedAt,
    glossaryCount: known.size,
    stats,
  });
  await Bun.write(REPORT_PATH, await formatJson(REPORT_PATH, report));
  console.log(JSON.stringify(report, null, 2));
  if (stopReason !== undefined) {
    console.log(`STOPPED: ${stopReason}`);
    process.exitCode = 2;
  }
}

if (import.meta.main) {
  await main();
}
