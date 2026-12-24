import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { gatewayCredentialsFromEnv } from "@shepherdjerred/llm-runtime/credentials";
import { GitHubClient } from "@shepherdjerred/ops-clients/github.ts";
import type { RenovateCandidateEnrichment } from "@shepherdjerred/ops-model/facets.ts";
import {
  RENOVATE_MIN_RELEASE_AGE_MS,
  RenovateRankingSnapshotSchema,
  type RankedRenovateUpdate,
  type RenovateRankingSnapshot,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { mapWithBoundedConcurrency } from "#activities/ops/renovate-delta/changelog-fetcher.ts";
import { EMPTY_CLUSTER_SNAPSHOT } from "#activities/ops/renovate-delta/cluster-versions.ts";
import { runRenovateDeltaEnrichmentPipeline } from "#activities/ops/renovate-delta/renovate-delta.ts";
import { EMPTY_REPO_MANIFESTS } from "#activities/ops/renovate-delta/repo-pins.ts";
import {
  RenovateDeltaIndexSchema,
  type CachedEnrichment,
  type RenovateDeltaIndex,
} from "#activities/ops/renovate-delta/cache/index.ts";
import {
  createS3RenovateDeltaStore,
  type RenovateDeltaStore,
} from "#activities/ops/renovate-delta/s3-cache.ts";
import {
  createCachedHttpUrlChecker,
  GoldenCorpusSchema,
  gradeEntryDeterministic,
  summarizeDeterministicGrades,
  type GoldenEvalCase,
} from "./grade-deterministic.ts";
import {
  gradeEntryQuality,
  JUDGE_MODEL,
  summarizeQualityGrades,
} from "./grade-quality.ts";
import {
  BaselineComparisonSchema,
  formatMarkdownReport,
  type EvalReport,
} from "./report-format.ts";

type EvalTarget = {
  readonly id: string;
  readonly entry: RenovateCandidateEnrichment;
  readonly goldenCase?: GoldenEvalCase;
};

const EVAL_CONCURRENCY = 8;
const JUDGE_CONCURRENCY = 4;

function usageText(): string {
  return [
    "Usage: bun run evals/renovate-delta/run.ts --mode <baseline-live|golden|live> [options]",
    "  --mode <mode>             baseline-live | golden | live (required)",
    "  --input <index.json>      Read a saved RenovateDeltaIndex JSON instead of S3",
    "  --out <report.json>       Write full structured JSON report",
    "  --md <report.md>          Write Markdown scorecard report",
    "  --judge                   Run cross-model LLM quality judge (gpt-6.1-terra)",
    "  --judge-limit <n|all>     Max items to judge (alias: --judge-sample)",
    "  --no-http-check           Skip live HTTP 200 verification for bestLinks",
    "  --compare <baseline.json> Print Before vs After delta table against baseline JSON",
    "  --no-exit-fail            Always exit 0 even when acceptance gates fail",
    "  -h, --help                Show this help",
  ].join("\n");
}

function parseJudgeLimit(raw: string | undefined): number | undefined {
  if (raw === undefined || raw.toLowerCase() === "all") return undefined;
  const parsed = Number(raw);
  if (!/^\d+$/u.test(raw) || !Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`Invalid --judge-limit value: ${raw}`);
  }
  return parsed;
}

function createInMemoryDeltaStore(): RenovateDeltaStore {
  const items = new Map<string, CachedEnrichment>();
  let latestIndex: RenovateDeltaIndex | undefined;
  return {
    getItem: (cacheKey: string) => Promise.resolve(items.get(cacheKey)),
    putItem: (item: CachedEnrichment) => {
      items.set(item.key, item);
      return Promise.resolve(item);
    },
    getLatestIndex: () => Promise.resolve(latestIndex),
    putLatestIndex: (index: RenovateDeltaIndex) => {
      latestIndex = index;
      return Promise.resolve();
    },
  };
}

function buildGoldenSnapshot(
  corpus: readonly GoldenEvalCase[],
  now: Date,
): RenovateRankingSnapshot {
  const candidates: RankedRenovateUpdate[] = corpus.map((item) => ({
    id: item.id,
    name: item.packageName,
    ecosystem: item.datasource,
    targets: [
      {
        manager: "eval-golden",
        datasource: item.datasource,
        packageName: item.packageName,
        filePath: item.filePath,
        currentValue: item.currentVersion,
        targetValue: item.targetVersion,
        currentVersion: item.currentVersion,
        targetVersion: item.targetVersion,
        currentDigest: item.currentDigest ?? null,
        digest: item.targetDigest ?? null,
        ...(item.lookupName === undefined
          ? {}
          : { lookupName: item.lookupName }),
        updateType: item.updateType,
        ...(item.sourceUrl === undefined ? {} : { sourceUrl: item.sourceUrl }),
        ...(item.changelogUrl === undefined
          ? {}
          : { changelogUrl: item.changelogUrl }),
      },
    ],
    urgency: "medium",
    effort: "s",
    needed: true,
    rationale: `Golden eval corpus case (${item.cohort})`,
    evidenceUrls: [],
    bake: {
      state: "ready",
      latestReleaseAt: new Date(
        now.getTime() - RENOVATE_MIN_RELEASE_AGE_MS,
      ).toISOString(),
      eligibleAt: now.toISOString(),
      reason: "golden-eval",
    },
    blockers: [],
  }));
  return RenovateRankingSnapshotSchema.parse({
    scannedAt: now.toISOString(),
    baseSha: "0".repeat(40),
    coverage: "complete",
    warnings: [],
    candidates,
  });
}

function extractUniqueIndexTargets(index: RenovateDeltaIndex): EvalTarget[] {
  const seen = new Map<string, EvalTarget>();
  for (const [candidateId, entries] of Object.entries(index.byCandidate)) {
    for (const cached of entries) {
      if (!seen.has(cached.key)) {
        seen.set(cached.key, {
          id: `${candidateId}:${cached.summary.packageName}`,
          entry: {
            ...cached.summary,
            checkedAt: cached.summary.checkedAt ?? cached.checkedAt,
          },
        });
      }
    }
  }
  return [...seen.values()].toSorted((left, right) =>
    left.entry.packageName.localeCompare(right.entry.packageName),
  );
}

async function loadIndexTargets(inputPath: string | undefined): Promise<{
  readonly targets: readonly EvalTarget[];
  readonly source: string;
}> {
  if (inputPath !== undefined) {
    const resolved = path.resolve(inputPath);
    const index = RenovateDeltaIndexSchema.parse(
      JSON.parse(await readFile(resolved, "utf8")),
    );
    return {
      targets: extractUniqueIndexTargets(index),
      source: `file:${resolved}`,
    };
  }
  const index = await createS3RenovateDeltaStore().getLatestIndex();
  if (index === undefined) {
    throw new Error(
      "No renovate-deltas/v2/latest-index.json found in S3 (pass --input <index.json>)",
    );
  }
  return {
    targets: extractUniqueIndexTargets(index),
    source: `s3:renovate-deltas/v2/latest-index.json (${index.updatedAt})`,
  };
}

async function runGoldenTargets(): Promise<{
  readonly targets: readonly EvalTarget[];
  readonly source: string;
}> {
  const raw = await readFile(
    new URL("golden-corpus.json", import.meta.url),
    "utf8",
  );
  const corpus = GoldenCorpusSchema.parse(JSON.parse(raw));
  const now = new Date();
  const snapshot = buildGoldenSnapshot(corpus, now);
  const memoryStore = createInMemoryDeltaStore();
  const envToken = Bun.env["GH_TOKEN"];
  const github =
    envToken === undefined || envToken === ""
      ? undefined
      : new GitHubClient({
          owner: "shepherdjerred",
          name: "monorepo",
          token: () => Promise.resolve(envToken),
        });
  const pipelineResult = await runRenovateDeltaEnrichmentPipeline({
    isFlagEnabled: () => Promise.resolve(true),
    readRanking: () => Promise.resolve(snapshot),
    loadManifests: () => Promise.resolve(EMPTY_REPO_MANIFESTS),
    loadClusterSnapshot: () => Promise.resolve(EMPTY_CLUSTER_SNAPSHOT),
    store: memoryStore,
    maxMissesPerRun: corpus.length,
    maxWebResearchPerRun: corpus.length,
    wallClockBudgetMs: 15 * 60 * 1000,
    now: () => now,
    ...(github === undefined ? {} : { github }),
  });
  if (pipelineResult.skipped)
    throw new Error(`Golden pipeline skipped: ${pipelineResult.reason}`);
  const index = await memoryStore.getLatestIndex();
  if (index === undefined)
    throw new Error(
      "Golden pipeline completed without writing in-memory index",
    );
  const targets: EvalTarget[] = corpus.map((goldenCase) => {
    const cached = index.byCandidate[goldenCase.id]?.[0];
    const entry: RenovateCandidateEnrichment =
      cached === undefined
        ? {
            packageName: goldenCase.packageName,
            state: "pending",
            currentVersion: goldenCase.currentVersion,
            targetVersion: goldenCase.targetVersion,
          }
        : {
            ...cached.summary,
            checkedAt: cached.summary.checkedAt ?? cached.checkedAt,
          };
    return { id: goldenCase.id, entry, goldenCase };
  });
  return {
    targets,
    source: `golden-corpus.json (${String(corpus.length)} cases, in-memory store)`,
  };
}

async function writeTextFile(filePath: string, content: string): Promise<void> {
  const resolved = path.resolve(filePath);
  await mkdir(path.dirname(resolved), { recursive: true });
  await writeFile(resolved, content, "utf8");
}

async function runQualityPass(
  targets: readonly EvalTarget[],
  limit: number | undefined,
): Promise<NonNullable<EvalReport["quality"]>> {
  const selected = limit === undefined ? targets : targets.slice(0, limit);
  const grades = await mapWithBoundedConcurrency(
    selected,
    JUDGE_CONCURRENCY,
    async (target) => await gradeEntryQuality(target.entry, { id: target.id }),
  );
  return {
    model: JUDGE_MODEL,
    summary: summarizeQualityGrades(grades),
    grades,
  };
}

/**
 * The shared runtime still accepts a direct key; an eval must not. Golden mode
 * runs the enrichment pipeline, so it calls models without --judge too.
 */
function requireGatewayForModelCalls(mode: string, judge: boolean): void {
  if (mode === "golden" || judge) gatewayCredentialsFromEnv();
}

async function main(): Promise<void> {
  const { values } = parseArgs({
    args: Bun.argv.slice(2),
    strict: true,
    options: {
      mode: { type: "string" },
      input: { type: "string" },
      out: { type: "string" },
      md: { type: "string" },
      judge: { type: "boolean", default: false },
      "judge-limit": { type: "string" },
      "judge-sample": { type: "string" },
      "no-http-check": { type: "boolean", default: false },
      compare: { type: "string" },
      "no-exit-fail": { type: "boolean", default: false },
      help: { type: "boolean", short: "h", default: false },
    },
  });
  if (values.help) {
    process.stdout.write(`${usageText()}\n`);
    return;
  }
  const mode = values.mode;
  if (mode !== "baseline-live" && mode !== "golden" && mode !== "live") {
    console.error(usageText());
    process.exitCode = 2;
    return;
  }
  const judgeLimit = parseJudgeLimit(
    values["judge-limit"] ?? values["judge-sample"],
  );

  requireGatewayForModelCalls(mode, values.judge);

  const { targets, source } =
    mode === "golden"
      ? await runGoldenTargets()
      : await loadIndexTargets(values.input);
  const skipHttpCheck = values["no-http-check"];
  const urlChecker = skipHttpCheck ? undefined : createCachedHttpUrlChecker();
  const deterministicGrades = await mapWithBoundedConcurrency(
    targets,
    EVAL_CONCURRENCY,
    async (target) =>
      await gradeEntryDeterministic(target.entry, {
        id: target.id,
        ...(target.goldenCase === undefined
          ? {}
          : { goldenCase: target.goldenCase }),
        ...(urlChecker === undefined ? {} : { checkUrl: urlChecker }),
        skipHttpCheck,
      }),
  );
  const deterministic = summarizeDeterministicGrades(deterministicGrades);
  const quality = values.judge
    ? await runQualityPass(targets, judgeLimit)
    : undefined;

  const report: EvalReport = {
    generatedAt: new Date().toISOString(),
    mode,
    source,
    httpCheckEnabled: !skipHttpCheck,
    deterministic,
    deterministicGrades,
    ...(quality === undefined ? {} : { quality }),
    gatesPassed:
      deterministic.total > 0 &&
      deterministic.overallPassed === deterministic.total &&
      (quality === undefined || quality.summary.passesGate),
  };

  const baseline =
    values.compare === undefined
      ? undefined
      : BaselineComparisonSchema.parse(
          JSON.parse(await readFile(path.resolve(values.compare), "utf8")),
        );
  const markdown = formatMarkdownReport(report, baseline);
  process.stdout.write(`${markdown}\n`);

  if (values.out !== undefined)
    await writeTextFile(values.out, `${JSON.stringify(report, null, 2)}\n`);
  if (values.md !== undefined) await writeTextFile(values.md, markdown);
  if (!report.gatesPassed && !values["no-exit-fail"]) process.exitCode = 1;
}

await main();
