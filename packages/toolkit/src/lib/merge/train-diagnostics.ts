import type {
  MergeTrainMember,
  MergeTrainWork,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { z } from "zod";
import { boundedLogs } from "#lib/ci/native-logs.ts";
import type { TrainFailedStep } from "./train-failure-types.ts";
import { sanitizeText } from "#lib/ci/redaction.ts";
import { isFailure } from "#lib/ci/status.ts";
import { pullPath, type GitHubRead } from "#lib/git-spice/merge-stack.ts";
import {
  nonWarningPipelineErrors,
  type WoodpeckerConfig,
  type WoodpeckerPipeline,
} from "#lib/woodpecker/ci.ts";

const MAX_EXCERPT_CHARS = 400;
const MAX_EXCERPT_LINES = 3;
const STEP_SUMMARY_TIMEOUT_MS = 8000;
const FAILED_LOGS_TIMEOUT_MS = 30_000;
const PR_FILES_PER_PAGE = 100;
const MAX_PR_FILES_PAGES = 3;

const ESC_CODE_POINT = 0x1b;

function findAnsiEnd(text: string, start: number): number {
  let index = start;
  while (index < text.length) {
    const ch = text[index] ?? "";
    if ((ch >= "A" && ch <= "Z") || (ch >= "a" && ch <= "z")) return index;
    index += 1;
  }
  return index;
}

function stripAnsi(text: string): string {
  let out = "";
  for (let index = 0; index < text.length; index += 1) {
    if (text.codePointAt(index) === ESC_CODE_POINT && text[index + 1] === "[") {
      index = findAnsiEnd(text, index + 2);
      continue;
    }
    out += text[index] ?? "";
  }
  return out;
}

const PullFileEntrySchema = z.object({
  filename: z.string().min(1),
});

type DisjointLaneRule = {
  readonly matchesLane: (workflowName: string) => boolean;
  readonly touchesOwnedFile: (filename: string) => boolean;
};

const DISJOINT_FLAKE_LANES: readonly DisjointLaneRule[] = [
  {
    matchesLane: (name) => name.startsWith("scout-design-audit-"),
    touchesOwnedFile: (file) =>
      file.startsWith("packages/scout-for-lol/") ||
      file.startsWith("packages/astro-opengraph-images/") ||
      file.startsWith("ci/ci-playwright/"),
  },
  {
    matchesLane: (name) => name === "docker-e2e",
    touchesOwnedFile: (file) =>
      file.startsWith("docker/") ||
      file === "docker" ||
      file.startsWith("ci/docker-e2e/") ||
      file === "ci/docker-e2e" ||
      /(?:^|\/)dockerfile(?:\.|$)/iu.test(file),
  },
];

function findDisjointLaneRule(
  workflowName: string,
): DisjointLaneRule | undefined {
  return DISJOINT_FLAKE_LANES.find((rule) => rule.matchesLane(workflowName));
}

function includedMembers(work: MergeTrainWork): MergeTrainMember[] {
  return work.members.filter((member) => member.status === "included");
}

function failedNonCompletionWorkflows(pipeline: WoodpeckerPipeline): string[] {
  return pipeline.workflows
    .filter(
      (workflow) =>
        workflow.name !== "ci-complete" &&
        (workflow.state === "failure" || workflow.state === "error"),
    )
    .map((workflow) => workflow.name);
}

/**
 * True when a 1-batch train has an early failure exclusively on known
 * disjoint-retryable browser/audit lanes while `verify` has not finished yet.
 * Waiting lets `verify` settle so we never flake-retry a PR that broke `verify`.
 */
export function shouldDeferEarlyFailureForDisjointLane(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
  earlyFailures: readonly string[],
): boolean {
  if (earlyFailures.length === 0) return false;
  if (work.flakeRetryEnabled === false) return false;
  if ((work.flakeRetries ?? 0) >= 1) return false;
  if (includedMembers(work).length !== 1) return false;
  if (!earlyFailures.every((name) => findDisjointLaneRule(name) !== undefined))
    return false;
  return pipeline.workflows.some(
    (workflow) =>
      workflow.name === "verify" &&
      ["created", "pending", "running"].includes(workflow.state),
  );
}

export async function readPrChangedFiles(
  pr: number,
  read: GitHubRead,
): Promise<string[] | null> {
  const files: string[] = [];
  for (let page = 1; page <= MAX_PR_FILES_PAGES; page += 1) {
    let raw: unknown;
    try {
      raw = await read(
        `${pullPath(pr)}/files?per_page=${String(PR_FILES_PER_PAGE)}&page=${String(page)}`,
      );
    } catch {
      // Fail closed when GitHub changed-file evidence cannot be read.
      return null;
    }
    const parsed = z.array(PullFileEntrySchema).safeParse(raw);
    if (!parsed.success) return null;
    for (const entry of parsed.data) files.push(entry.filename);
    if (parsed.data.length < PR_FILES_PER_PAGE) return files;
  }
  // More files remain beyond our safe page cap: fail closed rather than
  // guessing disjointness from a truncated file list.
  return null;
}

async function readBatchChangedFiles(
  batch: MergeTrainMember,
  read: GitHubRead,
): Promise<string[] | null> {
  const files: string[] = [];
  for (const member of batch.members) {
    const memberFiles = await readPrChangedFiles(member.pr, read);
    if (memberFiles === null) return null;
    files.push(...memberFiles);
  }
  return files;
}

/**
 * Check whether a failed 1-batch train qualifies for a single automatic
 * disjoint-lane flake retry (browser/audit lanes whose owned package paths
 * were not touched by any PR in the batch).
 */
export async function disjointLaneFlakeRetryReason(
  work: MergeTrainWork,
  pipeline: WoodpeckerPipeline,
  read: GitHubRead,
): Promise<string | null> {
  if (work.flakeRetryEnabled === false) return null;
  if ((work.flakeRetries ?? 0) >= 1) return null;
  const active = includedMembers(work);
  const solo = active[0];
  if (solo === undefined || active.length !== 1) return null;

  const verifyWorkflow = pipeline.workflows.find(
    (workflow) => workflow.name === "verify",
  );
  if (verifyWorkflow !== undefined && verifyWorkflow.state !== "success") {
    return null;
  }

  const failedNames = failedNonCompletionWorkflows(pipeline);
  if (failedNames.length === 0) return null;

  const rules = failedNames.map((name) => findDisjointLaneRule(name));
  if (rules.some((rule) => rule === undefined)) return null;

  const files = await readBatchChangedFiles(solo, read);
  if (files === null || files.length === 0) return null;

  for (const rule of rules) {
    if (rule === undefined) return null;
    if (files.some((file) => rule.touchesOwnedFile(file))) return null;
  }

  const prList = solo.members
    .map((member) => `#${String(member.pr)}`)
    .join(", ");
  return `Merge Train CI #${String(pipeline.number)} failed only on disjoint lane(s) (${failedNames.join(", ")}) untouched by ${prList}; running 1x automatic flake retry.`;
}

const HIGH_SIGNAL_FAILURE_PATTERNS: readonly RegExp[] = [
  /^Failed: \S+/u,
  /^Tasks: \S.*failed/iu,
  /^\d+\) \[[^\]]+\] › /u,
  /^[✘×] \d+ /u,
  /^FAIL \S+/u,
  /error TS\d+:/u,
  /Screenshot comparison failed/iu,
  /TimeoutError:/u,
  /AssertionError:/u,
  /\bError: expect\(/u,
  /ERROR run failed:/u,
  /error: script ".+" exited with code/iu,
];

const NOISE_LINE_RE =
  /^(?:[-=_*]{3,}|[│┌┐└┘├┤┬┴┼ ]+|exit code \d+|Process completed with exit code \d+|\d+ passed|at \S[^:]*:\d+:\d+\)?)$/iu;

function normalizeLogLine(raw: string): string {
  return stripAnsi(raw).replaceAll(/\s+/gu, " ").trim();
}

function truncateText(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text;
  if (maxChars <= 3) return text.slice(0, maxChars);
  return `${text.slice(0, maxChars - 3).trimEnd()}...`;
}

/**
 * Extract a concise, bounded (<=400 chars) 1–3 line failure excerpt from
 * Woodpecker step logs so `MergeStatus.reason` names the failing task or test.
 */
export function extractFailureExcerpt(
  logs: string,
  options: {
    readonly secrets?: readonly string[];
    readonly maxChars?: number;
  } = {},
): string | null {
  const maxChars = options.maxChars ?? MAX_EXCERPT_CHARS;
  const safe = sanitizeText(logs, options.secrets ?? []);
  const lines = safe
    .split(/\r?\n/u)
    .map((line) => normalizeLogLine(line))
    .filter((line) => line.length > 0);
  if (lines.length === 0) return null;

  const picked: string[] = [];
  const seen = new Set<string>();
  const addLine = (line: string) => {
    if (seen.has(line) || picked.length >= MAX_EXCERPT_LINES) return;
    seen.add(line);
    picked.push(line);
  };

  for (const line of lines) {
    if (HIGH_SIGNAL_FAILURE_PATTERNS.some((pattern) => pattern.test(line))) {
      addLine(line);
    }
  }

  if (picked.length === 0) {
    const meaningful = lines.filter((line) => !NOISE_LINE_RE.test(line));
    for (const line of meaningful.slice(-MAX_EXCERPT_LINES)) {
      addLine(line);
    }
  }

  if (picked.length === 0) return null;
  return truncateText(picked.join(" | "), maxChars);
}

function firstFailedStep(pipeline: WoodpeckerPipeline) {
  const failedWorkflows = pipeline.workflows
    .filter(
      (workflow) =>
        workflow.name !== "ci-complete" && isFailure(workflow.state),
    )
    .toSorted((left, right) => (left.finished ?? 0) - (right.finished ?? 0));
  for (const workflow of failedWorkflows) {
    const children = workflow.children ?? [];
    const step =
      children.find(
        (child) => child.name === workflow.name && isFailure(child.state),
      ) ??
      children.find(
        (child) => isFailure(child.state) && child.type !== "service",
      );
    if (step !== undefined) return { workflow, step };
  }
  return { workflow: failedWorkflows[0], step: undefined };
}

/**
 * Best-effort bounded tail fetch of the first failing workflow step for a
 * single-batch `ci-failed` reason. Never throws or blocks beyond 8 seconds.
 */
export async function fetchFailingStepSummary(
  pipeline: WoodpeckerPipeline,
  config: WoodpeckerConfig,
): Promise<string | null> {
  if (config.token === "") return null;
  try {
    const signal = AbortSignal.timeout(STEP_SUMMARY_TIMEOUT_MS);
    const { workflow, step } = firstFailedStep(pipeline);
    if (step !== undefined) {
      const logLines = await boundedLogs(
        `/api/repos/${String(config.repoId)}/logs/${String(pipeline.number)}/${String(step.id)}`,
        config,
        signal,
      );
      const excerpt = extractFailureExcerpt(logLines.slice(-120).join("\n"), {
        secrets: [config.token],
      });
      if (excerpt !== null) return excerpt;
    }
    const fallbackError =
      workflow?.error ??
      step?.error ??
      nonWarningPipelineErrors(pipeline)[0]?.message;
    if (fallbackError !== undefined && fallbackError.trim().length > 0) {
      return extractFailureExcerpt(fallbackError, { secrets: [config.token] });
    }
    return null;
  } catch {
    return null;
  }
}

/**
 * Full logs of every failed step, for the failure classifier. Null when any of
 * them is missing, because a verdict on part of the evidence could be wrong.
 */
export async function fetchFailedStepLogs(
  pipeline: WoodpeckerPipeline,
  config: WoodpeckerConfig,
): Promise<TrainFailedStep[] | null> {
  if (config.token === "") return null;
  const failed = pipeline.workflows.filter(
    (workflow) =>
      workflow.name !== "ci-complete" &&
      (workflow.state === "failure" || workflow.state === "error"),
  );
  const steps = failed.map((workflow) =>
    (workflow.children ?? []).filter(
      (child) =>
        (child.state === "failure" || child.state === "error") &&
        child.type !== "service",
    ),
  );
  if (failed.length === 0 || steps.some((found) => found.length === 0)) {
    return null;
  }
  const signal = AbortSignal.timeout(FAILED_LOGS_TIMEOUT_MS);
  try {
    return await Promise.all(
      steps.flat().map(async (step) => {
        const lines = await boundedLogs(
          `/api/repos/${String(config.repoId)}/logs/${String(pipeline.number)}/${String(step.id)}`,
          config,
          signal,
        );
        return {
          name: step.name,
          exitCode: step.exit_code,
          log: sanitizeText(lines.join("\n"), [config.token]),
        };
      }),
    );
  } catch {
    return null;
  }
}

export async function enrichSingleBatchFailureReason(
  work: MergeTrainWork,
  baseReason: string,
  pipeline: WoodpeckerPipeline,
  failingStepSummary?: (pipeline: WoodpeckerPipeline) => Promise<string | null>,
): Promise<string> {
  if (failingStepSummary === undefined || includedMembers(work).length !== 1) {
    return baseReason;
  }
  try {
    const summary = await failingStepSummary(pipeline);
    if (summary === null) return baseReason;
    const bounded = truncateText(normalizeLogLine(summary), MAX_EXCERPT_CHARS);
    return bounded.length === 0 ? baseReason : `${baseReason}: ${bounded}`;
  } catch {
    return baseReason;
  }
}
