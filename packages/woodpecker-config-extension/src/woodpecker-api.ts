import {
  fetchUpstream,
  readUpstreamJson,
  upstreamStatusError,
} from "#src/errors.ts";
import type { FetchLike } from "#src/http.ts";
import { z } from "zod";

/**
 * Minimal Woodpecker API client, used for one question: what is the newest
 * commit on the default branch whose pipeline succeeded?
 *
 * That commit is the base for change detection and for `TURBO_SCM_BASE`.
 * Resolving it here, rather than in a bootstrap step, means the value is known
 * before any step is generated, so it is written straight into each step's
 * environment with no handoff between steps.
 */

const PipelineSummarySchema = z.looseObject({
  commit: z.string(),
  status: z.string(),
});

const PipelineListSchema = z.array(PipelineSummarySchema);

/**
 * A pipeline's detail view, which carries its individual workflows.
 *
 * Each generated step is its own workflow, so per-step outcomes are read from
 * here rather than from the pipeline's overall status.
 */
/**
 * List entries used to locate candidate detail views while skipping aborted or
 * non-qualifying runs before making N+1 `/pipelines/:number` requests.
 */
const PipelineReferenceListSchema = z.array(
  z.looseObject({
    number: z.number().int().positive(),
    status: z.string(),
  }),
);

const SKIPPED_SUMMARY_STATUSES = new Set([
  "canceled",
  "killed",
  "skipped",
  "declined",
]);

const PipelineDetailSchema = z.looseObject({
  commit: z.string(),
  status: z.string(),
  workflows: z
    .array(z.looseObject({ name: z.string(), state: z.string() }))
    .default([]),
});

export type WoodpeckerApiOptions = {
  readonly baseUrl: string;
  readonly token: string;
  readonly fetchImpl?: FetchLike;
};

export type SuccessfulWorkflowPipeline = {
  readonly commit: string;
  readonly pipelineNumber: number;
};

/**
 * Newest successful commit on `branch`, or undefined when there is none.
 *
 * Undefined is a legitimate answer — a brand new repository, or a branch whose
 * history has never gone green — and callers must treat it as "compare against
 * nothing", which selects every lane. Returning a wrong-but-plausible base
 * would silently narrow CI instead.
 */
async function getJson(
  url: URL,
  options: WoodpeckerApiOptions,
): Promise<unknown> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const response = await fetchUpstream(
    "woodpecker",
    "could not list Woodpecker pipelines",
    () =>
      fetchImpl(url, {
        signal: AbortSignal.timeout(10_000),
        headers: { authorization: `Bearer ${options.token}` },
      }),
  );
  if (!response.ok) {
    throw upstreamStatusError(
      "woodpecker",
      response,
      `could not list Woodpecker pipelines (${response.status.toString()})`,
    );
  }
  return readUpstreamJson(
    "woodpecker",
    response,
    "could not parse Woodpecker pipeline response",
  );
}

function pipelinesUrl(repoId: number, options: WoodpeckerApiOptions): URL {
  return new URL(`/api/repos/${repoId.toString()}/pipelines`, options.baseUrl);
}

/**
 * Newest commit on `branch` where every named workflow succeeded.
 *
 * A green pipeline can have skipped artifact workflows. Requiring the named
 * producers prevents using a commit whose immutable inputs were never built.
 * Artifact reuse also requires complete pipeline success; verification-only
 * caching may retain successful work from an otherwise failed run.
 * The pipeline number addresses the original producer's immutable handoffs.
 *
 * Returns undefined when no recent pipeline qualifies, which callers must read
 * as "no base" -- building everything -- rather than as an error.
 */
function isCandidateSummary(
  status: string,
  requirePipelineSuccess: boolean | undefined,
): boolean {
  return (
    !SKIPPED_SUMMARY_STATUSES.has(status) &&
    (requirePipelineSuccess !== true || status === "success")
  );
}

function detailMatchesWorkflows(
  detail: z.infer<typeof PipelineDetailSchema>,
  workflowNames: readonly string[],
  requirePipelineSuccess: boolean | undefined,
): boolean {
  if (requirePipelineSuccess === true && detail.status !== "success") {
    return false;
  }
  const succeeded = new Set(
    detail.workflows
      .filter((workflow) => workflow.state === "success")
      .map((workflow) => workflow.name),
  );
  return workflowNames.every((name) => succeeded.has(name));
}

export async function lastPipelineWithSuccessfulWorkflows(
  repoId: number,
  branch: string,
  workflowNames: readonly string[],
  options: WoodpeckerApiOptions & {
    readonly scanLimit?: number;
    readonly requirePipelineSuccess?: boolean;
  },
): Promise<SuccessfulWorkflowPipeline | undefined> {
  const defaultLimit = options.requirePipelineSuccess === true ? 5 : 50;
  const scanLimit = options.scanLimit ?? defaultLimit;
  const listUrl = pipelinesUrl(repoId, options);
  listUrl.searchParams.set("branch", branch);
  // Verification may reuse successful workflows from a partially failed run.
  // Artifact inputs additionally require the complete producer to succeed.
  listUrl.searchParams.set("event", "push,manual");
  if (options.requirePipelineSuccess === true) {
    listUrl.searchParams.set("status", "success");
  }
  listUrl.searchParams.set("perPage", scanLimit.toString());

  const listed = PipelineReferenceListSchema.safeParse(
    await getJson(listUrl, options),
  );
  if (!listed.success) {
    throw new Error("unexpected Woodpecker pipeline list shape");
  }

  for (const summary of listed.data) {
    if (!isCandidateSummary(summary.status, options.requirePipelineSuccess))
      continue;
    const detailUrl = new URL(
      `/api/repos/${repoId.toString()}/pipelines/${summary.number.toString()}`,
      options.baseUrl,
    );
    const detail = PipelineDetailSchema.safeParse(
      await getJson(detailUrl, options),
    );
    if (
      detail.success &&
      detailMatchesWorkflows(
        detail.data,
        workflowNames,
        options.requirePipelineSuccess,
      )
    ) {
      return { commit: detail.data.commit, pipelineNumber: summary.number };
    }
  }
  return undefined;
}

export async function lastCommitWithSuccessfulWorkflows(
  repoId: number,
  branch: string,
  workflowNames: readonly string[],
  options: WoodpeckerApiOptions & { readonly scanLimit?: number },
): Promise<string | undefined> {
  const pipeline = await lastPipelineWithSuccessfulWorkflows(
    repoId,
    branch,
    workflowNames,
    options,
  );
  return pipeline?.commit;
}

export async function lastSuccessfulCommit(
  repoId: number,
  branch: string,
  options: WoodpeckerApiOptions,
): Promise<string | undefined> {
  const url = pipelinesUrl(repoId, options);
  url.searchParams.set("branch", branch);
  url.searchParams.set("status", "success");
  url.searchParams.set("event", "push");
  url.searchParams.set("perPage", "1");

  const parsed = PipelineListSchema.safeParse(await getJson(url, options));
  if (!parsed.success) {
    throw new Error("unexpected Woodpecker pipeline list shape");
  }

  // Filter on status again rather than trusting the query parameter: a server
  // that ignored it would otherwise hand back a failed build's commit as the
  // last known-good base.
  return parsed.data.find((pipeline) => pipeline.status === "success")?.commit;
}
