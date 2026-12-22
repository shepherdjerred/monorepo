import { MERGE_TRAIN_BRANCH_RE } from "@shepherdjerred/ops-model/merge-train.ts";
import { z } from "zod";
import type {
  MergeTrainRunObservation,
  WorkflowLaneRunObservation,
} from "./types.ts";

const MEMBER_PR_TRAILER_RE = /^Member-PR:\s*#(\d+)@[a-f\d]{40}$/gmu;
const PER_REQUEST_TIMEOUT_MS = 15_000;
const MAX_PIPELINE_PAGES = 12;
const PIPELINE_PAGE_SIZE = 50;
const MAX_DETAIL_PIPELINES = 80;
const DETAIL_CONCURRENCY = 4;

const FINISHED_STATUSES: ReadonlySet<string> = new Set([
  "success",
  "failure",
  "error",
  "killed",
  "canceled",
]);

const WoodpeckerSummarySchema = z.object({
  number: z.number().int().positive(),
  status: z.string(),
  commit: z.string().default(""),
  message: z.string().default(""),
  event: z.string().default(""),
  branch: z.string().default(""),
  ref: z.string().default(""),
  pr_draft: z.boolean().default(false),
  created: z.number().int().nonnegative().default(0),
  started: z.number().int().nonnegative().default(0),
  finished: z.number().int().nonnegative().default(0),
});

const WoodpeckerStepSchema = z.object({
  id: z.number().int().positive(),
  pid: z.number().int().nonnegative().default(0),
  name: z.string(),
  state: z.string(),
  type: z.string().default(""),
});

const WoodpeckerWorkflowSchema = z.object({
  name: z.string(),
  state: z.string(),
  started: z.number().int().nonnegative().default(0),
  finished: z.number().int().nonnegative().default(0),
  children: z.array(WoodpeckerStepSchema).nullable().default([]),
});

const WoodpeckerDetailSchema = WoodpeckerSummarySchema.extend({
  workflows: z.array(WoodpeckerWorkflowSchema).nullable().default([]),
});

export type WoodpeckerDetail = z.infer<typeof WoodpeckerDetailSchema>;
export type WoodpeckerSummary = z.infer<typeof WoodpeckerSummarySchema>;

export type CiBudgetFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type WoodpeckerAuditConfig = {
  readonly baseUrl: string;
  readonly token: string;
  readonly repoId: number;
};

export type WoodpeckerRequestContext = {
  readonly config: WoodpeckerAuditConfig;
  readonly fetchImpl: CiBudgetFetch;
  readonly signal: AbortSignal;
};

export function requestSignal(
  parent: AbortSignal,
  timeoutMs: number,
): AbortSignal {
  return AbortSignal.any([parent, AbortSignal.timeout(timeoutMs)]);
}

/** Extracts `Member-PR: #<num>@<sha>` trailers from a Merge Train commit message. */
export function parseTrainMemberPrs(message: string): number[] {
  const prs = new Set<number>();
  for (const match of message.matchAll(MEMBER_PR_TRAILER_RE)) {
    const parsed = Number(match[1]);
    if (Number.isSafeInteger(parsed) && parsed > 0) {
      prs.add(parsed);
    }
  }
  return [...prs];
}

export async function runBoundedPool<T, R>(
  items: readonly T[],
  concurrency: number,
  signal: AbortSignal,
  worker: (item: T) => Promise<R | null>,
): Promise<R[]> {
  const results: R[] = [];
  let cursor = 0;
  await Promise.all(
    Array.from({ length: Math.min(concurrency, items.length) }, async () => {
      while (!signal.aborted && cursor < items.length) {
        const current = items[cursor];
        cursor += 1;
        if (current === undefined) break;
        const value = await worker(current);
        if (value !== null) {
          results.push(value);
        }
      }
    }),
  );
  return results;
}

async function fetchWoodpeckerJson<T extends z.ZodType>(
  ctx: WoodpeckerRequestContext,
  apiPath: string,
  schema: T,
): Promise<z.infer<T>> {
  const response = await ctx.fetchImpl(new URL(apiPath, ctx.config.baseUrl), {
    headers: {
      accept: "application/json",
      authorization: `Bearer ${ctx.config.token}`,
    },
    redirect: "error",
    signal: requestSignal(ctx.signal, PER_REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(
      `Woodpecker ${apiPath} returned HTTP ${String(response.status)}`,
    );
  }
  return schema.parse(await response.json());
}

export async function listWindowPipelines(
  ctx: WoodpeckerRequestContext,
  windowStartIso: string,
  windowStartSec: number,
): Promise<WoodpeckerSummary[]> {
  const byNumber = new Map<number, WoodpeckerSummary>();
  for (let page = 1; page <= MAX_PIPELINE_PAGES; page += 1) {
    const query = new URLSearchParams({
      page: String(page),
      perPage: String(PIPELINE_PAGE_SIZE),
      after: windowStartIso,
    });
    const rows = await fetchWoodpeckerJson(
      ctx,
      `/api/repos/${String(ctx.config.repoId)}/pipelines?${query.toString()}`,
      z.array(WoodpeckerSummarySchema),
    );
    for (const row of rows) {
      const timestamp = row.finished > 0 ? row.finished : row.created;
      if (FINISHED_STATUSES.has(row.status) && timestamp >= windowStartSec) {
        byNumber.set(row.number, row);
      }
    }
    if (rows.length < PIPELINE_PAGE_SIZE) break;
  }
  return [...byNumber.values()].toSorted(
    (left, right) => right.number - left.number,
  );
}

function isPrPipeline(
  pipeline: Pick<WoodpeckerSummary, "ref" | "pr_draft">,
): boolean {
  return !pipeline.pr_draft && pipeline.ref.startsWith("refs/pull/");
}

function isMergeTrainPipeline(
  pipeline: Pick<WoodpeckerSummary, "branch">,
): boolean {
  return MERGE_TRAIN_BRANCH_RE.test(pipeline.branch);
}

export async function fetchPipelineDetails(
  ctx: WoodpeckerRequestContext,
  summaries: readonly WoodpeckerSummary[],
  onFailure: (source: string, error: unknown) => void,
): Promise<WoodpeckerDetail[]> {
  const selected = summaries
    .filter(
      (row) =>
        isPrPipeline(row) || isMergeTrainPipeline(row) || row.branch === "main",
    )
    .slice(0, MAX_DETAIL_PIPELINES);
  return await runBoundedPool(
    selected,
    DETAIL_CONCURRENCY,
    ctx.signal,
    async (row) => {
      try {
        return await fetchWoodpeckerJson(
          ctx,
          `/api/repos/${String(ctx.config.repoId)}/pipelines/${String(row.number)}`,
          WoodpeckerDetailSchema,
        );
      } catch (error) {
        onFailure("woodpecker_pipeline_detail", error);
        return null;
      }
    },
  );
}

export function extractLaneRuns(
  details: readonly WoodpeckerDetail[],
): WorkflowLaneRunObservation[] {
  const laneRuns: WorkflowLaneRunObservation[] = [];
  for (const pipeline of details) {
    const train = isMergeTrainPipeline(pipeline);
    if (!train && !isPrPipeline(pipeline)) continue;
    const kind = train ? "merge-train" : "pr";
    for (const workflow of pipeline.workflows ?? []) {
      if (
        workflow.state !== "success" ||
        workflow.started <= 0 ||
        workflow.finished <= workflow.started
      ) {
        continue;
      }
      laneRuns.push({
        pipeline: pipeline.number,
        lane: workflow.name,
        durationSeconds: workflow.finished - workflow.started,
        kind,
      });
    }
  }
  return laneRuns;
}

export function extractMergeTrainRuns(
  details: readonly WoodpeckerDetail[],
  mergedPrNumbers: ReadonlySet<number> | null,
): MergeTrainRunObservation[] {
  const matched = details.flatMap((pipeline) => {
    const match = MERGE_TRAIN_BRANCH_RE.exec(pipeline.branch);
    const trainId = match?.groups?.["id"];
    const attempt = Number(match?.groups?.["attempt"]);
    return trainId !== undefined && Number.isSafeInteger(attempt)
      ? [{ pipeline, trainId, attempt }]
      : [];
  });
  const maxAttemptByTrain = new Map<string, number>();
  for (const entry of matched) {
    maxAttemptByTrain.set(
      entry.trainId,
      Math.max(maxAttemptByTrain.get(entry.trainId) ?? 0, entry.attempt),
    );
  }
  return matched.map(({ pipeline, trainId, attempt }) => {
    const verify = (pipeline.workflows ?? []).find(
      (wf) => wf.name === "verify",
    );
    const verifyDurationSeconds =
      verify !== undefined &&
      verify.started > 0 &&
      verify.finished > verify.started
        ? verify.finished - verify.started
        : 0;
    const memberPrs = parseTrainMemberPrs(pipeline.message);
    const membersLanded =
      mergedPrNumbers === null ||
      memberPrs.length === 0 ||
      memberPrs.some((pr) => mergedPrNumbers.has(pr));
    const startedSec =
      pipeline.started > 0 ? pipeline.started : pipeline.created;
    const finishedSec =
      pipeline.finished > startedSec ? pipeline.finished : startedSec;
    return {
      pipeline: pipeline.number,
      trainId,
      attempt,
      startedAtMs: startedSec * 1000,
      finishedAtMs: finishedSec * 1000,
      verifyDurationSeconds,
      merged:
        pipeline.status === "success" &&
        attempt === maxAttemptByTrain.get(trainId) &&
        membersLanded,
    };
  });
}
