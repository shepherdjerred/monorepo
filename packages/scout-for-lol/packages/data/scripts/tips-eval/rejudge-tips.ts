// Re-judge the tips the eval already generated (both runs of all three models)
// with Sonnet, as batches: the same grounding, the same lookup tool, no
// regeneration. Writes .tips-eval/sonnet-judge.json.
//
//   rejudge-tips.ts --max-cost-usd 12 [--variants medium,low] [--runs 1,2]
//                   [--judge claude-sonnet-5-5]

import { parseArgs } from "node:util";
import {
  JUDGE_PROMPT_VERSION,
  JudgeDraftSchema,
  type TipVerdict,
  TipVerdictSchema,
  buildJudgePrompt,
} from "#src/tips/eval/judge.ts";
import {
  REJUDGE_PATH,
  type RejudgeFile,
  type RejudgedCase,
  readReports,
  reportKey,
} from "#src/tips/eval/rejudge.ts";
import { EVAL_MODELS } from "#src/tips/eval/report.ts";
import { GenerationBudget } from "#src/tips/model.ts";
import { mapPool } from "#src/tips/pool.ts";
import { knownSources } from "#src/tips/prompt.ts";
import { createWikiClient, lookupWikiPage } from "#src/tips/wiki.ts";
import {
  type BatchJob,
  createTipBatchClient,
  runBatchJobs,
} from "#scripts/tips-batch.ts";
import { reportedUnits } from "./reported-units.ts";
import { writeFormatted } from "./write-formatted.ts";

const WIKI_CACHE_DIRECTORY = `${import.meta.dir}/../../.tips-cache/wiki`;
const MAX_TOKENS = 3000;

type JobMeta = { report: string; caseIndex: number; tipCounts: number[] };

type RejudgeDraft = {
  verdicts: {
    index: number;
    correctness: string;
    useful: boolean;
    plain: boolean;
    reason: string;
    sources: string[];
  }[];
};

type PreparedRejudgeItem = {
  meta: JobMeta;
  key: string;
  prompt: ReturnType<typeof buildJudgePrompt>;
};

function collectVariantCases(
  results: Awaited<ReturnType<typeof runBatchJobs<RejudgeDraft>>>,
  prepared: readonly PreparedRejudgeItem[],
): { cases: RejudgedCase[]; failed: number } {
  const cases: RejudgedCase[] = [];
  let failed = 0;
  for (const [index, result] of results.entries()) {
    const item = prepared[index];
    if (item === undefined) {
      continue;
    }
    const total = item.meta.tipCounts.reduce((sum, count) => sum + count, 0);
    const draft =
      result.outcome.status === "ok" ? result.outcome.object : undefined;
    const lined =
      draft !== undefined &&
      draft.verdicts.length === total &&
      draft.verdicts.every((verdict, position) => verdict.index === position);
    if (draft === undefined || !lined) {
      failed += 1;
      continue;
    }
    let from = 0;
    const sets = item.meta.tipCounts.map((count) => {
      const slice = draft.verdicts
        .slice(from, from + count)
        .map((verdict): TipVerdict =>
          TipVerdictSchema.parse({
            correctness: verdict.correctness,
            useful: verdict.useful,
            plain: verdict.plain,
            reason:
              verdict.reason.trim() === ""
                ? "no reason"
                : verdict.reason.trim(),
            sources: knownSources(verdict.sources),
          }),
        );
      from += count;
      return slice;
    });
    cases.push({
      report: item.meta.report,
      case: item.meta.caseIndex,
      sets,
      costUsd: Math.round(result.costUsd * 1e6) / 1e6,
      toolCalls: result.toolCalls,
    });
  }
  return { cases, failed };
}

async function runRejudgeVariant(input: {
  effort: "low" | "medium" | "high";
  judge: string;
  prepared: readonly PreparedRejudgeItem[];
  wiki: ReturnType<typeof createWikiClient>;
  client: ReturnType<typeof createTipBatchClient>;
  budget: GenerationBudget;
  cache: { readonly type: "ephemeral"; readonly ttl: "5m" | "1h" };
  chunkSize: number;
  chunkConcurrency: number;
}): Promise<RejudgeFile["variants"][number]> {
  const {
    effort,
    judge,
    prepared,
    wiki,
    client,
    budget,
    cache,
    chunkSize,
    chunkConcurrency,
  } = input;
  const name = `${judge.replace(/^claude-/u, "").replace(/-5-5$/u, "")}-${effort}`;
  const jobs: BatchJob<RejudgeDraft>[] = prepared.map(({ prompt }, index) => ({
    id: `j${index.toString()}`,
    model: judge,
    system: prompt.system,
    prefix: prompt.prefix,
    rest: prompt.rest,
    schema: JudgeDraftSchema,
    effort,
    maxTokens: MAX_TOKENS,
    lookup: (title) => lookupWikiPage(wiki, title),
  }));
  console.log(`${name}: ${jobs.length.toString()} units`);
  const chunks: (typeof jobs)[] = [];
  for (let from = 0; from < jobs.length; from += chunkSize) {
    chunks.push(jobs.slice(from, from + chunkSize));
  }
  const results = (
    await mapPool(chunks, chunkConcurrency, (chunk, index) =>
      runBatchJobs(client, chunk, {
        budget,
        cache,
        log: (line) => {
          console.log(
            `${name} chunk ${(index + 1).toString()}/${chunks.length.toString()} ${line}`,
          );
        },
      }),
    )
  ).flat();
  const { cases, failed } = collectVariantCases(results, prepared);
  const sum = (pick: (result: (typeof results)[number]) => number): number =>
    results.reduce((total, result) => total + pick(result), 0);
  console.log(
    `${name}: ${cases.length.toString()} judged, ${failed.toString()} failed, $${sum((r) => r.costUsd).toFixed(3)} (standard price $${sum((r) => r.listUsd).toFixed(3)}); budget spent $${budget.spentUsd.toFixed(3)}`,
  );
  return {
    name,
    model: judge,
    effort,
    jobs: jobs.length,
    failed,
    rounds: sum((r) => r.rounds),
    toolCalls: sum((r) => r.toolCalls),
    tokens: {
      inputTokens: sum((r) => r.tokens.inputTokens),
      cacheReadTokens: sum((r) => r.tokens.cacheReadTokens),
      cacheWriteTokens: sum((r) => r.tokens.cacheWriteTokens),
      outputTokens: sum((r) => r.tokens.outputTokens),
    },
    costUsd: Math.round(sum((r) => r.costUsd) * 1e6) / 1e6,
    listUsd: Math.round(sum((r) => r.listUsd) * 1e6) / 1e6,
    cases,
  };
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    options: {
      "max-cost-usd": { type: "string" },
      variants: { type: "string", default: "medium,low" },
      runs: { type: "string", default: "1,2" },
      judge: { type: "string", default: "claude-sonnet-5-5" },
      chunk: { type: "string", default: "40" },
      concurrency: { type: "string", default: "2" },
      ttl: { type: "string", default: "5m" },
      out: { type: "string" },
    },
    strict: true,
  });
  const budget = new GenerationBudget(Number(values["max-cost-usd"]));
  const efforts = values.variants
    .split(",")
    .map((name) => name.trim())
    .map((name) => {
      if (name === "low" || name === "medium" || name === "high") {
        return name;
      }
      throw new Error(`unknown effort ${name}`);
    });
  const runs = values.runs.split(",").map((run) => Number(run));
  const reports = await readReports(EVAL_MODELS, runs);
  const client = createTipBatchClient();
  const wiki = createWikiClient({ cacheDirectory: WIKI_CACHE_DIRECTORY });
  const cache = {
    type: "ephemeral",
    ttl: values.ttl === "1h" ? "1h" : "5m",
  } as const;
  const chunkSize = Math.max(1, Math.floor(Number(values.chunk)));
  const chunkConcurrency = Math.max(1, Math.floor(Number(values.concurrency)));
  const outputPath = values.out ?? REJUDGE_PATH;

  const prepared: PreparedRejudgeItem[] = (
    await reportedUnits(reports, wiki)
  ).map(({ report, entry, caseIndex, sets, notes }) => {
    const meta: JobMeta = {
      report: reportKey(report),
      caseIndex,
      tipCounts: sets.map((set) => set.tips.length),
    };
    return {
      meta,
      key: `${entry.lane}:${entry.champions.join(":")}`,
      prompt: buildJudgePrompt(
        { lane: entry.lane, sets, notes },
        { shareAll: true },
      ),
    };
  });
  prepared.sort((left, right) =>
    left.key < right.key ? -1 : left.key > right.key ? 1 : 0,
  );

  const file: RejudgeFile = {
    generatedAt: new Date().toISOString(),
    judgePromptVersion: JUDGE_PROMPT_VERSION,
    variants: [],
  };
  for (const effort of efforts) {
    const variant = await runRejudgeVariant({
      effort,
      judge: values.judge,
      prepared,
      wiki,
      client,
      budget,
      cache,
      chunkSize,
      chunkConcurrency,
    });
    file.variants.push(variant);
    await writeFormatted(outputPath, JSON.stringify(file));
  }
}

if (import.meta.main) {
  await main();
}
