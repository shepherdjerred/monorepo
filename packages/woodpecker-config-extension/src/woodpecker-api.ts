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

const PushIdentity = z.object({
  number: z.number().int().positive(),
  branch: z.string(),
  event: z.literal("push"),
  ref: z.string(),
  commit: z.string().regex(/^[a-f\d]{40}$/u),
  status: z.enum(["running", "success", "failure"]),
  from_fork: z.literal(false).optional(),
});

/** A successful workflow alone can contain a skipped or missing command. */
function provedPush(
  summary: unknown,
  detail: z.infer<typeof PipelineDetailSchema>,
  names: readonly string[],
  branch: string,
): boolean {
  const listed = PushIdentity.safeParse(summary);
  const actual = PushIdentity.safeParse(detail);
  if (!listed.success || !actual.success) return false;
  for (const proof of [listed.data, actual.data]) {
    if (proof.branch !== branch || proof.ref !== `refs/heads/${branch}`)
      return false;
  }
  if (
    listed.data.number !== actual.data.number ||
    listed.data.commit !== actual.data.commit
  )
    return false;
  // Publication can fail after every browser partition passed. Only trust
  // that terminal state if both reads agree and Verify also completed.
  const failed = actual.data.status === "failure";
  if (failed !== (listed.data.status === "failure")) return false;
  const required = failed ? [...names, "verify"] : names;
  return required.every((name) => {
    const matching = detail.workflows.filter(
      (workflow) => workflow.name === name,
    );
    const commands = z
      .array(
        z.object({ name: z.string(), state: z.string(), type: z.string() }),
      )
      .safeParse(matching[0]?.["children"]);
    if (
      matching.length !== 1 ||
      matching[0]?.state !== "success" ||
      !commands.success
    )
      return false;
    const steps = commands.data.filter((step) => step.name === name);
    return (
      steps.length === 1 &&
      steps[0]?.type === "commands" &&
      steps[0].state === "success"
    );
  });
}

export type WoodpeckerApiOptions = {
  readonly baseUrl: string;
  readonly token: string;
  readonly fetchImpl?: FetchLike;
  readonly signal?: AbortSignal;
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
        signal: options.signal ?? AbortSignal.timeout(10_000),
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
    /** Only accept a matching earlier push and proof of executed commands. */
    readonly verifiedPushBefore?: number;
  },
): Promise<SuccessfulWorkflowPipeline | undefined> {
  const defaultLimit = options.requirePipelineSuccess === true ? 5 : 50;
  const scanLimit = options.scanLimit ?? defaultLimit;
  const listUrl = pipelinesUrl(repoId, options);
  listUrl.searchParams.set("branch", branch);
  // Verification may reuse successful workflows from a partially failed run.
  // Artifact inputs additionally require the complete producer to succeed.
  listUrl.searchParams.set(
    "event",
    options.verifiedPushBefore === undefined ? "push,manual" : "push",
  );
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

  for (const summary of listed.data.slice(0, scanLimit)) {
    if (
      options.verifiedPushBefore !== undefined &&
      summary.number >= options.verifiedPushBefore
    )
      continue;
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
      (options.verifiedPushBefore === undefined ||
        provedPush(summary, detail.data, workflowNames, branch)) &&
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
  options: WoodpeckerApiOptions & {
    readonly scanLimit?: number;
    readonly verifiedPushBefore?: number;
  },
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

type BrowserLookup = (
  repo: number,
  branch: string,
  before: number,
) => Promise<string | undefined>;
type Proof = { expires: number; result: ReturnType<BrowserLookup> };
const MAX_PUSHES = 16;

/** Woodpecker can request configuration twice for one push. Cleanup after
 * the first request can supersede an image waiter whose browser commands
 * the first lookup already proved. Keep that same comparison only for this
 * push. Every request still passes the trusted push checks before lookup. */
export function shareBrowserProof(
  lookup: BrowserLookup,
  now = () => performance.now(),
) {
  const entries = new Map<string, Proof>();
  return async (
    repo: number,
    branch: string,
    number: number,
    consumer: { readonly commit: string; readonly created: number },
  ) => {
    const { commit, created } = consumer;
    if (created < 1 || !/^[a-f\d]{40}$/u.test(commit))
      return lookup(repo, branch, number);

    const key = JSON.stringify([repo, branch, number, commit, created]);
    const start = now();
    const previous = entries.get(key);
    const reuse = previous !== undefined && start < previous.expires;
    const entry = reuse
      ? previous
      : {
          expires: start + 20_000,
          result: lookup(repo, branch, number),
        };
    if (!reuse) {
      entries.delete(key);
      if (entries.size >= MAX_PUSHES) {
        const oldest = entries.keys().next();
        if (oldest.done !== true) entries.delete(oldest.value);
      }
      entries.set(key, entry);
    }

    let base: string | undefined;
    try {
      base = await entry.result;
      if (base !== undefined) {
        process.stdout.write(
          JSON.stringify({
            component: "browser-proof",
            repo,
            number,
            commit,
            base,
            reuse,
          }) + "\n",
        );
      }
      return base;
    } finally {
      if (base === undefined && entries.get(key) === entry) entries.delete(key);
    }
  };
}
