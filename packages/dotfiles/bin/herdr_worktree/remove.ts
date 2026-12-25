// Removes a worktree for the Herdr dialog, which has already checked it, got
// the person's consent, and closed its space. Runs in herdr-new-worktree.
import { requireText } from "../herdr_new_worktree_labels.ts";
import { optionalWorktreeRetryId } from "../herdr-worker-cli-args.ts";
import {
  type CapturedProcess,
  captureHcExec,
  captureWorkerCommand,
  describeWorkerError,
  fields,
  firstErrorLine,
} from "../herdr_worker_cli.ts";

export type RemoveRequest = {
  readonly action: "remove";
  readonly machine: string | null;
  readonly repo: string;
  readonly repoMain: string;
  readonly repoTop: string;
  readonly title: string;
  /** The dialog warned about changed files or submodules. */
  readonly force: boolean;
  readonly retryId?: string;
};

/** The removal a request asks for, or null when it asks for a new worktree. */
export function parseRemoveRequest(json: string): RemoveRequest | null {
  const r = fields(JSON.parse(json), "Request");
  const action = r.get("action");
  if (action === undefined) return null;
  if (action !== "remove")
    throw new TypeError(`Unknown request action ${JSON.stringify(action)}.`);
  const force = r.get("force");
  if (typeof force !== "boolean")
    throw new TypeError("Request force must be a boolean.");
  const machine = r.get("machine") ?? null;
  const retryId = optionalWorktreeRetryId(r.get("retryId"));
  return {
    action,
    machine: machine === null ? null : requireText(machine, "machine"),
    repo: requireText(r.get("repo"), "repo"),
    repoMain: requireText(r.get("repoMain"), "repoMain"),
    repoTop: requireText(r.get("repoTop"), "repoTop"),
    title: requireText(r.get("title"), "title"),
    force,
    ...(retryId === undefined ? {} : { retryId }),
  };
}

/** What the sidebar reads while a removal runs, and after one fails. */
function removalStatus(
  request: RemoveRequest,
  state:
    | { readonly pid: number }
    | { readonly error: string; failedAt: string },
): Record<string, unknown> {
  const { retryId: _retryId, ...preserved } = request;
  const row = {
    machine: request.machine,
    repo: request.repo,
    step: "remove",
    title: request.title,
    branch: null,
    path: request.repoTop,
  };
  return "pid" in state
    ? { ...row, pid: state.pid }
    : { ...row, status: "failed", ...state, request: preserved };
}

function decoded(value: unknown): string {
  return typeof value === "string"
    ? Buffer.from(value, "base64").toString("utf8")
    : "";
}

/** Run a command on another machine through its core. */
export async function captureOnMachine(
  hcPath: string,
  machine: string,
  command: readonly string[],
): Promise<CapturedProcess> {
  const r = await captureHcExec([
    hcPath,
    "exec",
    "--json",
    "--on",
    machine,
    "--timeout",
    "600",
    "--",
    ...command,
  ]);
  if (r.code !== 0)
    throw new Error(
      `hc exec failed: ${firstErrorLine(r.stderr || r.stdout, "no output")}`,
    );
  const out = fields(JSON.parse(r.stdout), "hc exec output");
  const code = out.get("code");
  return {
    code: typeof code === "number" ? code : 1,
    stdout: decoded(out.get("stdout")),
    stderr: decoded(out.get("stderr")),
  };
}

/** `git worktree remove`; its own refusal is the error. The branch stays. */
export async function removeWorktree(
  request: RemoveRequest,
  hcPath: string,
): Promise<void> {
  const command = [
    "git",
    "-C",
    request.repoMain,
    "worktree",
    "remove",
    ...(request.force ? ["--force"] : []),
    request.repoTop,
  ];
  const r =
    request.machine === null
      ? await captureWorkerCommand(command)
      : await captureOnMachine(hcPath, request.machine, command);
  if (r.code !== 0)
    throw new Error(
      firstErrorLine(r.stderr || r.stdout, "git worktree remove failed."),
    );
}

type RemovalRun = {
  readonly publish: (status: Record<string, unknown>) => Promise<void>;
  readonly clear: () => Promise<void>;
  readonly remove: (request: RemoveRequest) => Promise<void>;
  readonly pid: number;
  readonly now: () => Date;
};

/** Removes it with a sidebar row; null when done, else why it failed. */
export async function runRemoval(
  request: RemoveRequest,
  run: RemovalRun,
): Promise<string | null> {
  try {
    // The row is only a display: removal goes on without it.
    await run
      .publish(removalStatus(request, { pid: run.pid }))
      .catch(() => null);
    await run.remove(request);
    await run.clear();
    return null;
  } catch (error) {
    const message = describeWorkerError(error);
    const failedAt = run.now().toISOString();
    await run
      .publish(removalStatus(request, { error: message, failedAt }))
      .catch(() => null);
    return message;
  }
}
