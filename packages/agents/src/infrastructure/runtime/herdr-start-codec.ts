import path from "node:path";
import { z } from "zod";
import type {
  DeliverGuidanceInput,
  RuntimeWorkerConfig,
  StartRunInput,
  StartRunResult,
} from "#domain/execution-runtime.ts";
import {
  firstNonEmptyLine,
  lastNonEmptyLine,
  qualifySessionRef,
} from "#infrastructure/runtime/herdr-probe-parse.ts";

const WorktreeOutcomeSchema = z.looseObject({
  ok: z.boolean(),
  terminal: z.string().nullable().optional(),
  branch: z.string().nullable().optional(),
  path: z.string().nullable().optional(),
  title: z.string().nullable().optional(),
  space: z.string().nullable().optional(),
  error: z.string().nullable().optional(),
});

export type HerdrWorktreeRequest = {
  readonly message: string;
  readonly provider: string;
  readonly machine: null;
  readonly repoMain: string;
  readonly repoTop: string;
  readonly root: string;
  readonly agentArgs: readonly string[];
  readonly safe: boolean;
  readonly launcher: "wrapper" | "profile";
  readonly argv: null;
  readonly tab: string | null;
  readonly sendMessage: true;
  readonly initiator: "machine";
  readonly labels: Readonly<Record<string, string>>;
  readonly title?: string;
  readonly branch?: string;
  readonly retryId?: string;
};

function repoBaseName(repoRoot: string): string {
  const segments = repoRoot
    .split(/[/\\]/u)
    .filter((segment) => segment.length > 0);
  return segments.at(-1) ?? "repo";
}

export function resolveWorktreesRoot(
  worker: RuntimeWorkerConfig,
  repoRoot: string,
  explicitRoot?: string,
): string {
  if (explicitRoot !== undefined && explicitRoot.length > 0) {
    return explicitRoot;
  }
  if (worker.worktreesRoot !== undefined && worker.worktreesRoot.length > 0) {
    return worker.worktreesRoot;
  }
  const repoName = repoBaseName(repoRoot);
  if (worker.platform === "win32") {
    const winHome = /^([A-Za-z]:\\Users\\[^\\]+)/u.exec(repoRoot)?.[1];
    return winHome === undefined
      ? path.win32.join(
          path.win32.dirname(repoRoot),
          ".herdr-worktrees",
          repoName,
        )
      : path.win32.join(winHome, ".herdr", "worktrees", repoName);
  }
  const posixHome = /^(\/(?:Users|home)\/[^/]+)/u.exec(repoRoot)?.[1];
  return posixHome === undefined
    ? path.posix.join(
        path.posix.dirname(repoRoot),
        ".herdr-worktrees",
        repoName,
      )
    : path.posix.join(posixHome, ".herdr", "worktrees", repoName);
}

export function buildWorktreeRequest(
  input: StartRunInput,
  repoRoot: string,
): HerdrWorktreeRequest {
  const labels: Record<string, string> = {
    ...input.labels,
    ...(input.source === undefined ? {} : { "agent.source": input.source }),
    "agent.initiator": "machine",
    "agent.origin": "machine",
    "agent.issue": input.issueIdentifier,
    "agent.assignment": input.assignmentId,
  };
  return {
    message: input.prompt,
    provider: input.provider,
    machine: null,
    repoMain: repoRoot,
    repoTop: repoRoot,
    root: resolveWorktreesRoot(input.worker, repoRoot, input.worktreesRoot),
    agentArgs: [...(input.agentArgs ?? [])],
    safe: input.safe ?? false,
    launcher: input.worker.platform === "win32" ? "profile" : "wrapper",
    argv: null,
    tab: input.title ?? null,
    sendMessage: true,
    initiator: "machine",
    labels,
    ...(input.title === undefined ? {} : { title: input.title }),
    ...(input.branch === undefined ? {} : { branch: input.branch }),
    ...(input.retryId === undefined ? {} : { retryId: input.retryId }),
  };
}

export function buildRemoteStartArgv(
  hcBinary: string,
  worker: RuntimeWorkerConfig,
  request: HerdrWorktreeRequest,
  timeoutSec: number,
): readonly string[] {
  const encoded = Buffer.from(JSON.stringify(request), "utf8").toString(
    "base64",
  );
  const boundedTimeout = Math.min(600, Math.max(1, Math.ceil(timeoutSec)));
  const prefix = [
    hcBinary,
    "exec",
    "--on",
    worker.id,
    "--timeout",
    String(boundedTimeout),
    "--",
  ];
  if (worker.platform === "win32") {
    const psScript = [
      `$env:HERDR_WORKTREE_REQUEST = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String('${encoded}'))`,
      // One statement: PowerShell rejects an `else` that follows a `;`.
      String.raw`if (Get-Command herdr-new-worktree -ErrorAction SilentlyContinue) { herdr-new-worktree --request-env --json } else { bun (Join-Path $HOME 'bin\herdr-new-worktree.ts') --request-env --json }`,
    ].join("; ");
    return [
      ...prefix,
      "pwsh",
      "-NoProfile",
      "-NonInteractive",
      "-Command",
      psScript,
    ];
  }
  const shScript = [
    'BIN="$HOME/bin/herdr-new-worktree"',
    '[ -x "$BIN" ] || BIN="$HOME/.local/bin/herdr-new-worktree"',
    '[ -x "$BIN" ] || BIN="herdr-new-worktree"',
    `HERDR_WORKTREE_REQUEST="$(printf %s '${encoded}' | base64 -d)" "$BIN" --request-env --json`,
  ].join("; ");
  return [...prefix, "sh", "-lc", shScript];
}

function toStartRunResult(
  workerId: string,
  parsed: z.infer<typeof WorktreeOutcomeSchema>,
  stderr: string,
): StartRunResult {
  if (!parsed.ok) {
    return {
      ok: false,
      sessionRef: null,
      workspaceRef: null,
      branch: parsed.branch ?? null,
      worktreePath: parsed.path ?? null,
      error:
        parsed.error ??
        firstNonEmptyLine(stderr) ??
        "herdr-new-worktree reported failure",
    };
  }
  const rawTerminal = parsed.terminal?.trim() ?? "";
  return {
    ok: true,
    sessionRef:
      rawTerminal.length > 0 ? qualifySessionRef(workerId, rawTerminal) : null,
    workspaceRef: parsed.space ?? parsed.title ?? null,
    branch: parsed.branch ?? null,
    worktreePath: parsed.path ?? null,
    error: null,
  };
}

export function parseStartRunOutcome(
  workerId: string,
  exitCode: number,
  stdout: string,
  stderr: string,
): StartRunResult {
  const line = lastNonEmptyLine(stdout);
  if (line !== null) {
    try {
      const parsed = WorktreeOutcomeSchema.parse(JSON.parse(line));
      return toStartRunResult(workerId, parsed, stderr);
    } catch {
      // Fall through to raw exit/stderr error reporting.
    }
  }
  const detail =
    firstNonEmptyLine(stderr) ??
    firstNonEmptyLine(stdout) ??
    `herdr-new-worktree exited ${String(exitCode)}`;
  return {
    ok: false,
    sessionRef: null,
    workspaceRef: null,
    branch: null,
    worktreePath: null,
    error: detail,
  };
}

export function formatGuidanceMessage(input: DeliverGuidanceInput): string {
  return `[Tracker guidance from ${input.author} on ${input.issueIdentifier}]\n${input.body}`;
}
