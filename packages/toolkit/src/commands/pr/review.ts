/**
 * `toolkit pr review` — see and clear a code-review provider's findings.
 *
 * The gate reports a count; this reports the findings behind it, deduplicated
 * across the surfaces the provider posted them on, with the handles needed to
 * act on each one.
 */

import {
  fetchHeadSha,
  listFindings,
  resolveFinding,
} from "#lib/review/findings.ts";
import {
  CODE_REVIEW_GATE_CONTEXT,
  codeReviewHarvestVerdict,
  gateStatusFor,
  harvestVerdict,
  prCodeReviewWorkflowId,
  REQUIRED_REVIEW_GATES,
  signalCodeReviewRecheck,
  type ReviewRecheckDeps,
} from "#lib/review/harvest.ts";
import {
  resolveProvider,
  STRICT_P0_P1_POLICY,
  type ReviewProvider,
} from "@shepherdjerred/code-review";
import { listReviewFeedback } from "#lib/review/feedback.ts";
import { describeFeedback } from "#lib/review/feedback-sources.ts";
import { resolvePrNumber } from "#lib/ci/github.ts";
import { sanitizeText } from "#lib/ci/redaction.ts";
import { resolveCredentials } from "#lib/credentials.ts";
import { buildPassthroughInvocation } from "#lib/passthrough.ts";

/**
 * Repository the CLI addresses when restarting a pipeline.
 *
 * `woodpecker-cli` takes a repository before the pipeline number, and accepts
 * either its numeric id or its slug. The slug is used here because it is the
 * same in every environment and needs no lookup.
 */
const WOODPECKER_REPO = "shepherdjerred/monorepo";

export type ReviewOptions = {
  repo?: string | undefined;
  provider?: string | undefined;
  json?: boolean | undefined;
  finding?: string | undefined;
  evidence?: string | undefined;
  all?: boolean | undefined;
  includeAll?: boolean | undefined;
};

const DEFAULT_REPO = "shepherdjerred/monorepo";
const DEFAULT_MAX_BLOCKING_PRIORITY = 3;

export function parseMaxBlockingPriority(raw: string | undefined): number {
  const value = raw?.trim();
  if (value === undefined || value === "") {
    return DEFAULT_MAX_BLOCKING_PRIORITY;
  }
  if (!/^[0-3]$/.test(value)) {
    throw new Error(
      `REVIEW_MAX_BLOCKING_PRIORITY must be an integer in [0,3], got ${raw ?? ""}`,
    );
  }
  return Number.parseInt(value, 10);
}

function maxBlockingPriority(): number {
  return parseMaxBlockingPriority(Bun.env["REVIEW_MAX_BLOCKING_PRIORITY"]);
}

function codeReviewMaxBlockingPriority(): number {
  const raw = Bun.env["REVIEW_MAX_BLOCKING_PRIORITY"]?.trim();
  return raw === undefined || raw === ""
    ? STRICT_P0_P1_POLICY.maxBlockingPriority
    : parseMaxBlockingPriority(raw);
}

function selectedProvider(options: ReviewOptions): ReviewProvider | undefined {
  return options.provider === undefined
    ? undefined
    : resolveProvider(options.provider);
}

/**
 * A GitHub token for the `code-review` library.
 *
 * This package's convention is that GitHub access costs the caller no token
 * setup, so the token is borrowed from an authenticated `gh` when the
 * environment does not already supply one. The library needs a token rather
 * than the CLI because it speaks GraphQL and paginates itself.
 */
function requireToken(): string {
  const fromEnvironment = Bun.env["GH_TOKEN"];
  if (fromEnvironment !== undefined && fromEnvironment.trim() !== "") {
    return fromEnvironment.trim();
  }
  const result = Bun.spawnSync(["gh", "auth", "token"]);
  const token = result.stdout.toString().trim();
  if (token === "" || result.exitCode !== 0) {
    throw new Error("No GitHub token: run `gh auth login`, or set GH_TOKEN.");
  }
  return token;
}

function requirePr(prNumber: string | undefined = ""): number {
  const parsed = Number.parseInt(prNumber, 10);
  if (!Number.isInteger(parsed) || parsed <= 0) {
    throw new Error("A pull request number is required");
  }
  return parsed;
}

export async function reviewListCommand(
  prNumber: string | undefined,
  options: ReviewOptions = {},
): Promise<void> {
  const repo = options.repo ?? DEFAULT_REPO;
  const number = await resolvePrNumber(prNumber, repo);
  const token = requireToken();
  const report = await listReviewFeedback({
    repo,
    number,
    token,
    provider: options.provider,
    all: options.includeAll,
  });
  const lines = [
    `${repo}#${String(number)} @ ${report.head.slice(0, 12)}`,
    ...report.providers
      .filter((provider) => provider.blockedReason !== null)
      .map(
        (provider) =>
          `${provider.id}: review blocked (${String(provider.blockedReason)})`,
      ),
    `${String(report.findings.length)} feedback item(s)`,
    ...report.findings.map((finding) => describeFeedback(finding)),
  ];
  console.log(
    sanitizeText(
      options.json === true
        ? JSON.stringify(report, null, 2)
        : lines.join("\n\n"),
      [token],
    ),
  );
}

export async function reviewResolveCommand(
  prNumber: string | undefined,
  options: ReviewOptions = {},
): Promise<void> {
  const repo = options.repo ?? DEFAULT_REPO;
  const number = requirePr(prNumber);
  const key = options.finding;
  const evidence = options.evidence;
  if (key === undefined || key.trim() === "") {
    throw new Error(
      "--finding <key> is required (see: toolkit pr review list)",
    );
  }
  // A dismissal without a reason is indistinguishable from silencing the
  // finding, so the reason is not optional.
  if (evidence === undefined || evidence.trim() === "") {
    throw new Error(
      "--evidence <text> is required: say what makes this finding resolved",
    );
  }

  const token = requireToken();
  const provider = selectedProvider(options);
  const { head, findings } = await listFindings({
    repo,
    number,
    token,
    provider,
  });
  const matches = findings.filter(
    (finding) => finding.key === key || finding.title === key,
  );
  let finding = matches[0];
  if (finding === undefined && key.startsWith("thread:")) {
    finding = {
      key,
      title: key,
      priority: null,
      path: null,
      line: null,
      isResolved: false,
      isOutdated: false,
      threadId: key.slice("thread:".length),
      commentId: null,
      url: null,
    };
  }
  if (finding === undefined) {
    throw new Error(
      `No finding matching "${key}" on ${repo}#${String(number)}`,
    );
  }
  if (matches.length > 1) {
    throw new Error(
      `"${key}" matches ${String(matches.length)} findings; use the exact key`,
    );
  }

  const outcome = await resolveFinding({
    repo,
    number,
    token,
    finding,
    evidence,
  });
  // Report each surface by what actually happened to it. `chippedComment` is
  // false both when the finding has no comment to chip and when the chip was
  // already there, and reporting those the same way tells a reader the command
  // skipped work it never had to do.
  const comment =
    finding.commentId === null
      ? "no review comment"
      : outcome.chippedComment
        ? "chipped the review comment"
        : "review comment already marked";
  const thread =
    finding.threadId === null
      ? "no review thread"
      : outcome.resolvedThread
        ? "resolved the review thread"
        : "review thread already resolved";
  console.log(`${finding.title ?? finding.key}: ${comment}, ${thread}`);
  if (repo === DEFAULT_REPO) {
    try {
      await signalCodeReviewRecheck(
        prCodeReviewWorkflowId(repo, number, head),
        [token],
      );
    } catch {
      // Best-effort wakeup: Temporal rechecks blocking threads every 60s, and
      // `toolkit pr review recheck <PR>` remains available explicitly.
    }
  }
}

export async function reviewRecheckCommand(
  prNumber: string | undefined,
  options: ReviewOptions = {},
  deps: ReviewRecheckDeps = {},
): Promise<void> {
  const repo = options.repo ?? DEFAULT_REPO;
  const number = await (deps.resolvePr ?? resolvePrNumber)(prNumber, repo);
  const token = (deps.getToken ?? requireToken)();
  const headSha = await (deps.fetchHead ?? fetchHeadSha)({
    repo,
    number,
    token,
  });
  const workflowId = prCodeReviewWorkflowId(repo, number, headSha);
  await signalCodeReviewRecheck(workflowId, [token], deps);
  const output =
    options.json === true
      ? JSON.stringify(
          {
            repo,
            pr: number,
            head: headSha,
            workflowId,
            signal: "recheckReview",
            signaled: true,
          },
          null,
          2,
        )
      : `${repo}#${String(number)} @ ${headSha.slice(0, 12)}: signaled ${workflowId} (recheckReview)`;
  console.log(sanitizeText(output, [token]));
}

async function harvestCodeReviewGate(input: {
  repo: string;
  number: number;
  prHead: string;
  token: string;
  retry: boolean;
}): Promise<boolean> {
  const gate = await gateStatusFor({
    repo: input.repo,
    ref: input.prHead,
    token: input.token,
    context: CODE_REVIEW_GATE_CONTEXT,
  });
  if (gate === null) {
    return false;
  }
  if (gate.state !== "failure") {
    console.log(
      `#${String(input.number)} ${CODE_REVIEW_GATE_CONTEXT}: not retryable — gate is ${gate.state}`,
    );
    return true;
  }
  const threshold = codeReviewMaxBlockingPriority();
  const report = await listReviewFeedback({
    repo: input.repo,
    number: input.number,
    token: input.token,
  });
  const blockingCount = report.findings.filter(
    (finding) =>
      finding.provider !== null &&
      !finding.isResolved &&
      !finding.isOutdated &&
      finding.priority !== null &&
      finding.priority <= threshold,
  ).length;
  const verdict = codeReviewHarvestVerdict({ gate, blockingCount });
  if (!verdict.retryable) {
    console.log(
      `#${String(input.number)} ${CODE_REVIEW_GATE_CONTEXT}: not retryable — ${verdict.reason}`,
    );
    return true;
  }
  const latestHead = await fetchHeadSha({
    repo: input.repo,
    number: input.number,
    token: input.token,
  });
  if (report.head !== input.prHead || latestHead !== input.prHead) {
    console.log(
      `#${String(input.number)} ${CODE_REVIEW_GATE_CONTEXT}: not retryable — PR head changed during harvest; run harvest again`,
    );
    return true;
  }
  if (!input.retry) {
    console.log(
      `#${String(input.number)} ${CODE_REVIEW_GATE_CONTEXT}: retryable — toolkit pr review recheck ${String(input.number)}`,
    );
    return true;
  }
  const workflowId = prCodeReviewWorkflowId(
    input.repo,
    input.number,
    input.prHead,
  );
  await signalCodeReviewRecheck(workflowId, [input.token]);
  console.log(
    `#${String(input.number)} ${CODE_REVIEW_GATE_CONTEXT}: signaled ${workflowId} (recheckReview)`,
  );
  return true;
}

async function harvestProviderGate(input: {
  repo: string;
  number: number;
  prHead: string;
  token: string;
  blockingPriority: number;
  retry: boolean;
  gateDefinition: (typeof REQUIRED_REVIEW_GATES)[number];
}): Promise<void> {
  const { repo, number, prHead, token, blockingPriority, gateDefinition } =
    input;
  const provider = resolveProvider(gateDefinition.providerId);
  const gate = await gateStatusFor({
    repo,
    ref: prHead,
    token,
    context: gateDefinition.context,
  });
  if (gate?.state !== "failure") {
    const reason = gate === null ? "no gate status" : `gate is ${gate.state}`;
    console.log(
      `#${String(number)} ${provider.displayName}: not retryable — ${reason}`,
    );
    return;
  }

  const {
    head: reviewedHead,
    findings,
    reviewState,
  } = await listFindings({ repo, number, token, provider, head: prHead });
  const verdict = harvestVerdict({
    gate,
    reviewedAtHead: reviewState.reviewedCommit === prHead,
    completionSignal: reviewState.completionSignal,
    blockingCount: findings.filter(
      (finding) =>
        !finding.isResolved &&
        finding.priority !== null &&
        finding.priority <= blockingPriority,
    ).length,
  });

  if (!verdict.retryable) {
    console.log(
      `#${String(number)} ${provider.displayName}: not retryable — ${verdict.reason}`,
    );
    return;
  }
  const latestHead = await fetchHeadSha({ repo, number, token });
  if (reviewedHead !== prHead || latestHead !== prHead) {
    console.log(
      `#${String(number)} ${provider.displayName}: not retryable — PR head changed during harvest; run harvest again`,
    );
    return;
  }
  // Retrying is a write, so it is opt-in. Printing the command by default
  // makes the read-only run useful rather than merely safe.
  if (!input.retry) {
    console.log(
      `#${String(number)} ${provider.displayName}: retryable — toolkit woodpecker pipeline start ${WOODPECKER_REPO} ${verdict.pipelineNumber}`,
    );
    return;
  }
  await restartCiPipeline(verdict.pipelineNumber);
  console.log(
    `#${String(number)} ${provider.displayName}: restarted pipeline ${verdict.pipelineNumber}`,
  );
}

export async function reviewHarvestCommand(
  prNumbers: string[],
  options: ReviewOptions = {},
): Promise<void> {
  const repo = options.repo ?? DEFAULT_REPO;
  const token = requireToken();
  const numbers = prNumbers.map((value) => requirePr(value));
  const blockingPriority = maxBlockingPriority();
  if (numbers.length === 0) {
    throw new Error("At least one pull request number is required");
  }

  for (const number of numbers) {
    const prHead = await fetchHeadSha({ repo, number, token });
    const handledCodeReview = await harvestCodeReviewGate({
      repo,
      number,
      prHead,
      token,
      retry: options.all === true,
    });
    if (handledCodeReview) {
      continue;
    }
    for (const gateDefinition of REQUIRED_REVIEW_GATES) {
      await harvestProviderGate({
        repo,
        number,
        prHead,
        token,
        blockingPriority,
        retry: options.all === true,
        gateDefinition,
      });
    }
  }
}

/**
 * Restart a whole pipeline.
 *
 * Woodpecker links a status at the pipeline and restarts at that granularity,
 * so this re-runs the gate rather than one step inside it.
 */
async function restartCiPipeline(pipelineNumber: string): Promise<void> {
  // Same token chain as `toolkit woodpecker` dispatch (env, config, Keychain);
  // the invocation also supplies the WOODPECKER_SERVER default. Stderr stays
  // piped (not spawnPassthroughInvocation's inherit) so the failure below
  // keeps its exact text.
  await resolveCredentials(["WOODPECKER_TOKEN"]);
  const invocation = buildPassthroughInvocation(
    "woodpecker",
    ["pipeline", "start", WOODPECKER_REPO, pipelineNumber],
    { ...Bun.env },
  );
  if (invocation === null) {
    throw new Error("toolkit: unknown passthrough command: woodpecker");
  }
  const result = Bun.spawnSync([invocation.executable, ...invocation.args], {
    env: invocation.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  if (result.exitCode !== 0) {
    throw new Error(
      `woodpecker-cli pipeline start ${pipelineNumber} failed: ${result.stderr.toString().trim()}`,
    );
  }
}
