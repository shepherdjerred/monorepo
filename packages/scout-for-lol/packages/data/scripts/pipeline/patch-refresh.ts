// Refresh affected units in the published champion-tip corpus using the same
// Sonnet generation, deterministic checks and independent judge as the full run.
import { parseArgs } from "node:util";
import { unlink } from "node:fs/promises";
import { format } from "oxfmt";
import { costForDecisionUsage, getModel } from "@shepherdjerred/llm-models";
import { patchChanges } from "#src/data-dragon/patch-changes.ts";
import { latestVersion } from "#src/data-dragon/version.ts";
import { ChampionIdSchema } from "#src/model/core/identifiers.ts";
import { getChampionById } from "#src/model/riot/champion-registry.ts";
import { GenerationBudget, TipBudgetExceededError } from "#src/tips/model.ts";
import {
  buildChampionFiles,
  buildIndex,
  fileIssues,
} from "#src/tips/output/champion-output.ts";
import {
  CHAMPION_FILE_MAX_BYTES,
  CHAMPION_TIPS_TOTAL_MAX_BYTES,
  ChampionTipsFileSchema,
  ChampionTipsIndexSchema,
  championTipsPath,
  type ChampionTipsFile,
} from "#src/tips/output/champion-tips.ts";
import { loadFactIndex } from "#src/tips/output/refs.ts";
import { TIP_PROMPT_VERSION } from "#src/tips/prompt.ts";
import { GENERAL_TIPS_MIN, MATCHUP_TIPS_MIN } from "#src/tips/schema.ts";
import { DECISION_MODEL } from "#scripts/decisions/client.ts";
import { createContext } from "./context.ts";
import { toStored } from "./full-run.ts";
import { generatePass } from "./generate.ts";
import {
  PatchRefreshProgressSchema,
  planPublishedTipRefresh,
} from "./patch-refresh-plan.ts";
import { triage } from "./triage.ts";
import { loadUnit } from "./units.ts";

const GENERATED = `${import.meta.dir}/../../src/tips/generated`;
const PROGRESS = `${import.meta.dir}/patch-refresh-progress.json`;

async function formatJson(path: string, value: unknown): Promise<string> {
  const result = await format(path, JSON.stringify(value), {
    printWidth: 80,
    sortPackageJson: false,
  });
  if (result.errors.length > 0) throw new Error(`Could not format ${path}`);
  return result.code;
}

function decideReserveUsd(): number {
  const contextWindow = getModel(DECISION_MODEL)?.contextWindow;
  const cost =
    contextWindow === undefined
      ? undefined
      : costForDecisionUsage(DECISION_MODEL, {
          inputTokens: contextWindow,
          cacheWriteTokens: contextWindow,
        });
  if (cost === undefined) throw new Error("Missing Decisions budget bounds");
  return cost;
}

function mergeReplacement(
  file: ChampionTipsFile,
  updated: ChampionTipsFile,
): ChampionTipsFile | undefined {
  for (const set of updated.general) {
    if (set.tips.filter((tip) => tip.hidden !== true).length < GENERAL_TIPS_MIN)
      return undefined;
  }
  for (const set of updated.matchups) {
    if (set.tips.filter((tip) => tip.hidden !== true).length < MATCHUP_TIPS_MIN)
      return undefined;
  }
  return {
    ...file,
    general: file.general.map((set) => {
      const patch = updated.general.find((entry) => entry.lane === set.lane);
      return patch === undefined ? set : { ...patch, combos: set.combos };
    }),
    matchups: file.matchups.map((set) => {
      const patch = updated.matchups.find(
        (entry) => entry.lane === set.lane && entry.opponent === set.opponent,
      );
      return patch === undefined ? set : { ...patch, comboRefs: set.comboRefs };
    }),
  };
}

type RefreshSummary = {
  current: number;
  generated: number;
  dropped: number;
  notStarted: number;
  stoppedByBudget: boolean;
  spentUsd: number;
  modelCalls: number;
};

function wrapDecisionsBudget(
  ctx: Awaited<ReturnType<typeof createContext>>,
  budget: GenerationBudget,
  reserveUsd: number,
): void {
  const decisions = ctx.decisions;
  ctx.decisions = {
    async judgeUnit(prompt, tips) {
      budget.reserve(reserveUsd);
      const result = await decisions.judgeUnit(prompt, tips);
      budget.settle(reserveUsd, {
        inputTokens: result.inputTokens,
        cachedInputTokens: result.cachedInputTokens,
        outputTokens: 0,
        costUsd: result.costUsd,
      });
      if (result.costUsd > reserveUsd)
        throw new Error("Decisions exceeded its reserved budget");
      return result;
    },
  };
}

function buildValidatedUpdates(
  builtFiles: ReadonlyMap<string, ChampionTipsFile>,
  files: ReadonlyMap<string, ChampionTipsFile>,
  refs: Awaited<ReturnType<typeof loadFactIndex>>,
): Map<string, ChampionTipsFile> | undefined {
  const updates = new Map<string, ChampionTipsFile>();
  for (const [key, replacement] of builtFiles) {
    const existing = files.get(key);
    const merged = existing
      ? mergeReplacement(existing, replacement)
      : undefined;
    if (merged === undefined || fileIssues(merged, refs).length > 0)
      return undefined;
    updates.set(key, merged);
  }
  return updates.size === builtFiles.size ? updates : undefined;
}

async function refreshCandidate(input: {
  ctx: Awaited<ReturnType<typeof createContext>>;
  entry: ReturnType<typeof planPublishedTipRefresh>["candidates"][number];
  model: string;
  budget: GenerationBudget;
  reserveUsd: number;
  refs: Awaited<ReturnType<typeof loadFactIndex>>;
  files: Map<string, ChampionTipsFile>;
  changed: Set<string>;
  progress: Record<string, { patch: string; inputHash: string }>;
}): Promise<"generated" | "dropped"> {
  const {
    ctx,
    entry,
    model,
    budget,
    reserveUsd,
    refs,
    files,
    changed,
    progress,
  } = input;
  const unit = await loadUnit({ ...entry, wiki: ctx.wiki, model, earlier: [] });
  budget.reserve(reserveUsd);
  try {
    await generatePass(ctx, [unit]);
  } finally {
    budget.release(reserveUsd);
  }
  if (unit.origin === "failed") return "dropped";
  await triage(ctx, [unit], "triage");
  const stored = toStored(ctx, unit);
  if (stored === undefined) return "dropped";
  const built = buildChampionFiles(
    [stored],
    { model, patch: latestVersion, promptVersion: TIP_PROMPT_VERSION },
    {
      index: refs,
      glossary: ctx.glossary,
      championKeyOf: (id) => getChampionById(ChampionIdSchema.parse(id))?.key,
    },
  );
  if (
    built.failed.length > 0 ||
    built.files.size !== entry.championIds.length
  ) {
    return "dropped";
  }
  const updates = buildValidatedUpdates(built.files, files, refs);
  if (updates === undefined) return "dropped";
  for (const [key, file] of updates) {
    files.set(key, file);
    changed.add(key);
  }
  progress[entry.key] = { patch: latestVersion, inputHash: stored.inputHash };
  return "generated";
}

async function writeRefreshedFiles(input: {
  changed: ReadonlySet<string>;
  files: ReadonlyMap<string, ChampionTipsFile>;
  bytes: Map<string, number>;
  index: ReturnType<typeof ChampionTipsIndexSchema.parse>;
  indexPath: string;
  model: string;
  summary: RefreshSummary;
  progress: Record<string, { patch: string; inputHash: string }>;
  hasProgress: boolean;
}): Promise<void> {
  const outputs = new Map<string, string>();
  for (const key of input.changed) {
    const file = ChampionTipsFileSchema.parse(input.files.get(key));
    const path = `${GENERATED}/${championTipsPath(key)}`;
    const text = await formatJson(path, file);
    const size = Buffer.byteLength(text);
    if (size > CHAMPION_FILE_MAX_BYTES)
      throw new Error(`Tips exceed the size budget for ${key}`);
    input.bytes.set(key, size);
    outputs.set(path, text);
  }
  const totalBytes = [...input.bytes.values()].reduce((t, s) => t + s, 0);
  if (totalBytes > CHAMPION_TIPS_TOTAL_MAX_BYTES)
    throw new Error("Tips exceed the total size budget");
  const complete =
    input.summary.notStarted === 0 && input.summary.dropped === 0;
  const patch = complete ? latestVersion : input.index.patch;
  const nextIndex = buildIndex(input.files, input.bytes, {
    patch,
    model: input.model,
    promptVersion: TIP_PROMPT_VERSION,
  });
  outputs.set(
    input.indexPath,
    await formatJson(input.indexPath, ChampionTipsIndexSchema.parse(nextIndex)),
  );
  if (!complete) {
    const sorted = Object.fromEntries(
      Object.entries(input.progress).toSorted(),
    );
    outputs.set(
      PROGRESS,
      await formatJson(PROGRESS, PatchRefreshProgressSchema.parse(sorted)),
    );
  }
  for (const [path, text] of outputs) await Bun.write(path, text);
  if (complete && input.hasProgress) await unlink(PROGRESS);
}

async function runCandidateLoop(input: {
  candidates: ReturnType<typeof planPublishedTipRefresh>["candidates"];
  model: string;
  maxCostUsd: number;
  budget: GenerationBudget;
  reserveUsd: number;
  files: Map<string, ChampionTipsFile>;
  changed: Set<string>;
  progress: Record<string, { patch: string; inputHash: string }>;
  summary: RefreshSummary;
}): Promise<void> {
  const ctx = await createContext({
    generator: input.model,
    maxCostUsd: input.maxCostUsd,
    maxSearches: 0,
  });
  ctx.budget = input.budget;
  wrapDecisionsBudget(ctx, input.budget, input.reserveUsd);
  const refs = await loadFactIndex(ctx.glossary.keys());
  for (const entry of input.candidates) {
    try {
      const outcome = await refreshCandidate({ ...input, ctx, entry, refs });
      if (outcome === "generated") input.summary.generated += 1;
      else input.summary.dropped += 1;
    } catch (error) {
      if (!(error instanceof TipBudgetExceededError)) throw error;
      input.summary.stoppedByBudget = true;
      break;
    }
  }
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      model: { type: "string", default: "" },
      "max-cost-usd": { type: "string" },
      "summary-path": { type: "string" },
      plan: { type: "boolean" },
    },
  });
  const model = values.model;
  const maxCostUsd = Number(values["max-cost-usd"]);
  if (
    model === "" ||
    (values.plan !== true && (!Number.isFinite(maxCostUsd) || maxCostUsd <= 0))
  ) {
    throw new Error(
      "Specify --model and a positive --max-cost-usd for a paid run",
    );
  }

  const indexPath = `${GENERATED}/index.json`;
  const index = ChampionTipsIndexSchema.parse(await Bun.file(indexPath).json());
  if (index.model !== model || index.promptVersion !== TIP_PROMPT_VERSION) {
    throw new Error("A model or prompt change requires a full corpus refresh");
  }
  const files = new Map<string, ChampionTipsFile>();
  const bytes = new Map<string, number>();
  for (const entry of index.champions) {
    const file = Bun.file(`${GENERATED}/${championTipsPath(entry.key)}`);
    files.set(entry.key, ChampionTipsFileSchema.parse(await file.json()));
    bytes.set(entry.key, file.size);
  }

  const progressFile = Bun.file(PROGRESS);
  const hasProgress = await progressFile.exists();
  const progress = hasProgress
    ? PatchRefreshProgressSchema.parse(await progressFile.json())
    : {};
  const plan = planPublishedTipRefresh({
    files,
    notes: patchChanges,
    fromDataDragon: index.patch,
    throughDataDragon: latestVersion,
    progress,
  });
  console.log(
    `Published corpus: ${index.champions.length.toString()} champions; ${plan.candidates.length.toString()} affected and ${plan.current.toString()} unchanged units`,
  );
  if (values.plan === true) return;
  const budget = new GenerationBudget(maxCostUsd);
  const summary: RefreshSummary = {
    current: plan.current,
    generated: 0,
    dropped: 0,
    notStarted: plan.candidates.length,
    stoppedByBudget: false,
    spentUsd: 0,
    modelCalls: 0,
  };
  const changed = new Set<string>();
  const reserveUsd = decideReserveUsd();
  if (plan.candidates.length > 0 && maxCostUsd < reserveUsd) {
    summary.stoppedByBudget = true;
  } else if (plan.candidates.length > 0) {
    await runCandidateLoop({
      candidates: plan.candidates,
      model,
      maxCostUsd,
      budget,
      reserveUsd,
      files,
      changed,
      progress,
      summary,
    });
  }
  summary.notStarted -= summary.generated + summary.dropped;
  summary.spentUsd = budget.spentUsd;
  summary.modelCalls = budget.summary().calls;
  if (summary.spentUsd > maxCostUsd)
    throw new Error("Tip refresh exceeded its budget");

  if (changed.size > 0) {
    await writeRefreshedFiles({
      changed,
      files,
      bytes,
      index,
      indexPath,
      model,
      summary,
      progress,
      hasProgress,
    });
  }

  if (values["summary-path"] !== undefined) {
    await Bun.write(values["summary-path"], JSON.stringify(summary));
  }
}

if (import.meta.main) await main();
