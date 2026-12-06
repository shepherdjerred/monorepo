/**
 * Finding review gates that failed for a reason that has since gone away.
 *
 * The gate fails when its deadline expires before the provider's review lands.
 * If the review arrives afterwards and carries nothing blocking, the job is
 * simply stale: re-running it passes without a single change to the PR. That
 * rule is fully decidable, and re-deciding it by hand on every stuck PR is how
 * it was applied before this existed.
 */

import { githubGet } from "@shepherdjerred/code-review/github-request";
import { z } from "zod";
import { sanitizeText } from "#lib/ci/redaction.ts";
import { requiredCredentialsFor } from "#lib/credential-commands.ts";
import { resolveCredentials } from "#lib/credentials.ts";
import {
  buildPassthroughInvocation,
  lookupExecutable,
} from "#lib/passthrough.ts";

const GITHUB_API = "https://api.github.com";

/**
 * Status context posted by Temporal's PR code-review workflow.
 */
export const CODE_REVIEW_GATE_CONTEXT = "ci/code-review";

/**
 * Legacy status context posted by Woodpecker's pre-cutover review workflow.
 *
 * Woodpecker names a per-workflow status `ci/woodpecker/<event>/<workflow>`,
 * so this follows the generated lane's key rather than a hand-written label.
 */
export const CODEX_GATE_CONTEXT = "ci/woodpecker/pr/codex-review-gate";

/** The legacy provider gate inspected when `ci/code-review` is absent. */
export const REQUIRED_REVIEW_GATES = [
  { providerId: "codex", context: CODEX_GATE_CONTEXT },
] as const;

/** Exact Temporal workflow ID matching `packages/temporal/src/shared/ci/code-review.ts`. */
export function prCodeReviewWorkflowId(
  repo: string,
  prNumber: number,
  headSha: string,
): string {
  const [owner, repoName, extra] = repo.split("/");
  if (
    owner === undefined ||
    repoName === undefined ||
    extra !== undefined ||
    owner === "" ||
    repoName === ""
  ) {
    throw new Error(`Expected <owner>/<repo>, got "${repo}"`);
  }
  return `pr-code-review/${owner}/${repoName}/${String(prNumber)}/${headSha}`;
}

const StatusSchema = z.object({
  state: z.string(),
  statuses: z.array(
    z.object({
      context: z.string(),
      state: z.string(),
      target_url: z.string().nullable(),
    }),
  ),
});

export type GateStatus = {
  state: string;
  targetUrl: string | null;
};

/**
 * The pipeline a gate status points at.
 *
 * Woodpecker links a status at `…/pipeline/<number>` and restarts at pipeline
 * granularity, so this returns the pipeline number and the retry re-runs the
 * gate rather than one job inside it.
 */
export function pipelineNumberFromTargetUrl(
  targetUrl: string | null,
): string | null {
  if (targetUrl === null) return null;
  // Woodpecker links a status at .../pipeline/<number>, so the retry unit is
  // the pipeline rather than one job inside it. Matched strictly: every
  // non-null value here is reported as retryable and acted on.
  const match = /\/pipeline\/(?<number>\d+)(?:$|[/?#])/u.exec(targetUrl);
  return match?.groups?.["number"] ?? null;
}

/** The `rel="next"` URL of a GitHub `Link` header, or null on the last page. */
export function nextPageUrl(link: string | null): string | null {
  if (link === null) return null;
  for (const part of link.split(",")) {
    const match = /<([^>]+)>\s*;\s*rel="next"/u.exec(part);
    if (match?.[1] !== undefined) return match[1];
  }
  return null;
}

/**
 * The review gate's status for a commit, or null when it posted none.
 *
 * The commit-status list is paginated, and `null` here is read by
 * `harvestVerdict` as "this PR has no gate to retry". Stopping at the first
 * page would turn a gate that merely sorted onto a later page into that answer
 * — a stale gate reported as nothing to do, which is the one outcome this
 * module exists to prevent. So every page is read before answering `null`.
 */
export async function gateStatusFor(input: {
  repo: string;
  ref: string;
  token: string;
  context?: string;
}): Promise<GateStatus | null> {
  const context = input.context ?? CODEX_GATE_CONTEXT;
  let url: string | null =
    `${GITHUB_API}/repos/${input.repo}/commits/${input.ref}/status?per_page=100`;
  while (url !== null) {
    const response = await githubGet(url, { token: input.token });
    if (!response.ok) {
      throw new Error(
        `Could not read status for ${input.repo}@${input.ref}: ` +
          `${String(response.status)} ${response.statusText}`,
      );
    }
    const parsed = StatusSchema.parse(await response.json());
    const gate = parsed.statuses.find((status) => status.context === context);
    if (gate !== undefined) {
      return { state: gate.state, targetUrl: gate.target_url };
    }
    url = nextPageUrl(response.headers.get("link"));
  }
  return null;
}

export type HarvestVerdict =
  | { retryable: true; pipelineNumber: string }
  | { retryable: false; reason: string };

/**
 * Whether a failed gate is stale rather than correct.
 *
 * Every condition has to hold: the gate failed, the review that exists is for
 * the commit the gate judged, the provider actually finished, and nothing it
 * found blocks. Retrying on any weaker rule re-runs a job that will fail again,
 * which reads as flakiness rather than as the gate doing its job.
 */
export function harvestVerdict(input: {
  gate: GateStatus | null;
  reviewedAtHead: boolean;
  completionSignal: string;
  blockingCount: number;
}): HarvestVerdict {
  if (input.gate === null)
    return { retryable: false, reason: "no gate status" };
  if (input.gate.state !== "failure") {
    return { retryable: false, reason: `gate is ${input.gate.state}` };
  }
  if (!input.reviewedAtHead) {
    return { retryable: false, reason: "no review for this head yet" };
  }
  if (input.completionSignal === "none") {
    return { retryable: false, reason: "provider has not finished reviewing" };
  }
  if (input.blockingCount > 0) {
    return {
      retryable: false,
      reason: `${String(input.blockingCount)} blocking finding(s) remain`,
    };
  }
  const pipelineNumber = pipelineNumberFromTargetUrl(input.gate.targetUrl);
  return pipelineNumber === null
    ? { retryable: false, reason: "gate status names no CI pipeline" }
    : { retryable: true, pipelineNumber };
}

export type CodeReviewHarvestVerdict =
  | { retryable: true }
  | { retryable: false; reason: string };

/**
 * Whether a failed `ci/code-review` status can be cleared by signaling
 * Temporal's `recheckReview` handler because zero blocking findings remain.
 */
export function codeReviewHarvestVerdict(input: {
  gate: GateStatus | null;
  blockingCount: number;
}): CodeReviewHarvestVerdict {
  if (input.gate === null) {
    return { retryable: false, reason: "no gate status" };
  }
  if (input.gate.state !== "failure") {
    return { retryable: false, reason: `gate is ${input.gate.state}` };
  }
  if (input.blockingCount > 0) {
    return {
      retryable: false,
      reason: `${String(input.blockingCount)} blocking finding(s) remain`,
    };
  }
  return { retryable: true };
}

export type ReviewRecheckDeps = {
  env?: Record<string, string | undefined>;
  resolvePr?: (prNumber: string | undefined, repo: string) => Promise<number>;
  getToken?: () => string;
  fetchHead?: (input: {
    repo: string;
    number: number;
    token: string;
  }) => Promise<string>;
  resolveTemporalCredentials?: () => Promise<void>;
  lookupTemporalExecutable?: (
    executable: string,
    pathValue: string | undefined,
  ) => string | null;
  spawnSync?: (
    cmd: string[],
    options: {
      env: Record<string, string | undefined>;
      stdin: "ignore";
      stdout: "pipe";
      stderr: "pipe";
    },
  ) => {
    exitCode: number;
    stdout: Uint8Array;
    stderr: Uint8Array;
  };
};

export async function signalCodeReviewRecheck(
  workflowId: string,
  secrets: readonly string[] = [],
  deps: ReviewRecheckDeps = {},
): Promise<void> {
  const resolveTemporal =
    deps.resolveTemporalCredentials ??
    (() =>
      resolveCredentials(
        requiredCredentialsFor("temporal", undefined, Bun.env, []),
      ));
  await resolveTemporal();
  const invocation = buildPassthroughInvocation(
    "temporal",
    [
      "--namespace",
      "prod",
      "workflow",
      "signal",
      "--workflow-id",
      workflowId,
      "--name",
      "recheckReview",
    ],
    deps.env ?? { ...Bun.env },
  );
  if (invocation === null) {
    throw new Error("toolkit: unknown passthrough command: temporal");
  }
  const executable = (deps.lookupTemporalExecutable ?? lookupExecutable)(
    invocation.executable,
    invocation.env["PATH"],
  );
  if (executable === null) {
    throw new Error(
      `toolkit: required executable not found: ${invocation.executable}`,
    );
  }
  const run = deps.spawnSync ?? Bun.spawnSync;
  const result = run([executable, ...invocation.args], {
    env: invocation.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    const stderr = sanitizeText(
      new TextDecoder().decode(result.stderr).trim(),
      secrets,
    );
    const stdout = sanitizeText(
      new TextDecoder().decode(result.stdout).trim(),
      secrets,
    );
    const detail = stderr || stdout || `exit code ${String(result.exitCode)}`;
    throw new Error(`temporal workflow signal ${workflowId} failed: ${detail}`);
  }
}
