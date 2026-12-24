/**
 * Opening a commander session for an incident through `herdr-new-worktree`
 * (packages/dotfiles/bin): a new worktree and agent chat whose first message
 * makes that agent the commander. The message reaches downstream argv, so it
 * carries only a dispatch handle (see `dispatch-handles.ts`), never the token.
 */
import { stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { IncidentDetail } from "@shepherdjerred/incidents/contract";

/** `herdr_new_worktree_core.ts` `Request`, field for field. */
export type SpawnRequest = {
  readonly message: string;
  readonly branch: string;
  readonly title: string;
  readonly provider: string | null;
  readonly machine: string | null;
  readonly repoMain: string;
  readonly repoTop: string;
  readonly root: string;
  readonly agentArgs: readonly string[];
  readonly safe: boolean;
  readonly launcher: "wrapper" | "profile";
  readonly argv: readonly string[] | null;
  readonly tab: string | null;
  readonly sendMessage: boolean;
  readonly initiator?: "human" | "machine" | undefined;
  readonly labels?: Readonly<Record<string, string>> | undefined;
};

export type RepoLocation = {
  readonly repoMain: string;
  readonly repoTop: string;
  readonly root: string;
};

export type SpawnOutcome =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

export type Spawner = (request: SpawnRequest) => Promise<SpawnOutcome>;

export type WorktreeCollisionCheck = {
  /** True when the candidate worktree directory already exists on disk. */
  readonly pathExists: (worktreePath: string) => boolean | Promise<boolean>;
  /** True when a local git branch ref already exists in the repository. */
  readonly branchExists: (branch: string) => boolean | Promise<boolean>;
};

const MAX_BRANCH_ATTEMPTS = 99;

/** Matches `herdr_new_worktree_core.ts` `slug`: slashes and punctuation become dashes. */
export function worktreeSlug(branch: string): string {
  return branch.replaceAll(/[^\w.-]+/g, "-").replaceAll(/^-+|-+$/g, "");
}

async function entryExists(target: string): Promise<boolean> {
  try {
    await stat(target);
    return true;
  } catch {
    return false;
  }
}

/** Default collision check against the local filesystem and main git repo. */
export function defaultWorktreeCollisionCheck(
  repo: RepoLocation,
): WorktreeCollisionCheck {
  return {
    pathExists: (worktreePath) => entryExists(worktreePath),
    branchExists: async (branch) => {
      if (!(await entryExists(repo.repoMain))) return false;
      try {
        const result = Bun.spawnSync(
          ["git", "show-ref", "--verify", "--quiet", `refs/heads/${branch}`],
          {
            cwd: repo.repoMain,
            stdout: "ignore",
            stderr: "ignore",
            windowsHide: true,
          },
        );
        return result.exitCode === 0;
      } catch {
        return false;
      }
    },
  };
}

/**
 * Pick the first unused branch (`incident/<id>`, then `incident/<id>-2`,
 * `incident/<id>-3`, ...) whose worktree path (`<repo.root>/<slug(branch)>`)
 * and local branch ref do not already exist, so re-dispatch after a lapsed
 * lease never collides with an earlier attempt's worktree.
 */
export async function chooseIncidentBranch(
  identifier: string,
  repo: RepoLocation,
  check: WorktreeCollisionCheck = defaultWorktreeCollisionCheck(repo),
): Promise<string> {
  const base = `incident/${identifier.toLowerCase()}`;
  for (let attempt = 1; attempt <= MAX_BRANCH_ATTEMPTS; attempt += 1) {
    const candidate = attempt === 1 ? base : `${base}-${String(attempt)}`;
    const worktreePath = path.join(repo.root, worktreeSlug(candidate));
    if (
      !(await check.pathExists(worktreePath)) &&
      !(await check.branchExists(candidate))
    ) {
      return candidate;
    }
  }
  throw new Error(
    `No free worktree branch found for ${identifier} after ${String(MAX_BRANCH_ATTEMPTS)} attempts`,
  );
}

/** The variable `herdr-new-worktree --request-env` reads its request from. */
export const SPAWN_REQUEST_VARIABLE = "HERDR_WORKTREE_REQUEST";
export const REDACTED = "[redacted]";

function git(args: string[], cwd: string): string {
  const result = Bun.spawnSync(["git", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const out = result.stdout.toString().trim();
  if (out === "" || result.exitCode !== 0)
    throw new Error(
      `git ${args.join(" ")} failed in ${cwd}: ${result.stderr.toString().trim() || "no output"}`,
    );
  return out;
}

/** Where the new worktree goes: `~/.herdr/worktrees/<repo>`, like the Herdr dialog. */
export function repoLocation(
  cwd: string = process.cwd(),
  home: string = os.homedir(),
): RepoLocation {
  const commonDir = path.resolve(
    git(["rev-parse", "--path-format=absolute", "--git-common-dir"], cwd),
  );
  const repoMain = path.dirname(commonDir);
  return {
    repoMain,
    repoTop: path.resolve(git(["rev-parse", "--show-toplevel"], cwd)),
    root: path.join(home, ".herdr/worktrees", path.basename(repoMain)),
  };
}

/** The first message: everything the new agent needs to take command. */
export function commanderMessage(
  incident: IncidentDetail,
  dispatch: { handle: string; leaseExpiresAt: string },
  hubUrl: string | null,
): string {
  const id = incident.identifier;
  const hub = hubUrl === null ? "" : ` --hub-url ${hubUrl}`;
  const links = incident.links.map(
    (link) =>
      `- ${link.kind} ${link.ref}${link.title === undefined ? "" : ` (${link.title})`}${link.url === undefined ? "" : ` ${link.url}`}`,
  );
  const suspect = incident.suspect;
  const suspectLine =
    suspect === null
      ? []
      : [
          `Suspected cause: ${[
            suspect.prNumber === undefined
              ? null
              : `PR #${String(suspect.prNumber)}`,
            suspect.commitSha === undefined
              ? null
              : `commit ${suspect.commitSha}`,
            suspect.branch === undefined ? null : `branch ${suspect.branch}`,
            suspect.author === undefined ? null : `author ${suspect.author}`,
          ]
            .filter((part) => part !== null)
            .join(", ")}`,
        ];
  return [
    `You are the incident commander for ${id}: ${incident.title}.`,
    `Severity ${incident.severity}, status ${incident.status}. Systems: ${incident.systems.join(", ")}${incident.components.length === 0 ? "" : ` (components: ${incident.components.join(", ")})`}.`,
    `Exit condition: ${incident.exitCondition}`,
    ...(incident.summary === "" ? [] : [`Summary: ${incident.summary}`]),
    ...(incident.impact === null ? [] : [`Impact: ${incident.impact}`]),
    ...suspectLine,
    ...(links.length === 0 ? [] : ["Links:", ...links]),
    `Incident page: ${incident.url}`,
    "",
    `First, claim command on this machine. The handle is single-use and the lease lapses at ${dispatch.leaseExpiresAt}, after which another agent may be dispatched:`,
    `  toolkit incident claim ${id} --dispatch-handle ${dispatch.handle}${hub}`,
    ...(hubUrl === null
      ? []
      : [
          `This incident lives on ${hubUrl}: pass --hub-url ${hubUrl} to every toolkit incident command.`,
        ]),
    "",
    "Then load the incident-response skill and work the incident until its exit condition holds.",
    `Other agents are blocked on ${id} and waiting with toolkit incident wait; they resume when it resolves.`,
    `Post milestones with toolkit incident update ${id}${hub} --body "<what changed>".`,
    `Resolve with evidence that the exit condition holds: toolkit incident view ${id}${hub} for the revision, then toolkit incident resolve ${id}${hub} --expected-revision <N> --note "<evidence>".`,
  ].join("\n");
}

function normalizeMachine(value: string | null | undefined): string | null {
  if (value === undefined || value === null) return null;
  const trimmed = value.trim();
  return trimmed === "" ? null : trimmed;
}

/**
 * The spawn request. `hubUrl` is the Hub this caller used, or null for the
 * default one; a non-default Hub is named in every command of the message.
 */
export function spawnRequest(
  incident: IncidentDetail,
  dispatch: {
    handle: string;
    leaseExpiresAt: string;
    provider: string;
    machine?: string | null | undefined;
    branch?: string | undefined;
    /** Provider CLI args for the lease's model tier/effort. */
    agentArgs?: readonly string[] | undefined;
  },
  repo: RepoLocation,
  hubUrl: string | null,
): SpawnRequest {
  if (dispatch.provider === "auto") {
    throw new Error('spawnRequest requires a resolved provider, not "auto"');
  }
  const machine = normalizeMachine(
    dispatch.machine === undefined
      ? Bun.env["HERDR_INCIDENT_SPAWN_MACHINE"]
      : dispatch.machine,
  );
  return {
    message: commanderMessage(incident, dispatch, hubUrl),
    branch: dispatch.branch ?? `incident/${incident.identifier.toLowerCase()}`,
    title: `${incident.identifier}: ${incident.title.trim().slice(0, 60)}`,
    provider: dispatch.provider,
    machine,
    repoMain: repo.repoMain,
    repoTop: repo.repoTop,
    root: repo.root,
    agentArgs: dispatch.agentArgs ?? [],
    safe: false,
    launcher: process.platform === "win32" ? "profile" : "wrapper",
    argv: null,
    tab: `${incident.identifier} commander`,
    sendMessage: true,
    initiator: "machine",
    labels: { "agent.source": "incident" },
  };
}

/** herdr-new-worktree allocates a worktree and opens the space; give it time. */
const SPAWN_TIMEOUT_MS = 180_000;

function lastLine(text: string): string | null {
  const lines = text
    .trim()
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "");
  return lines.at(-1) ?? null;
}

async function emptyAfter(ms: number): Promise<string> {
  await Bun.sleep(ms);
  return "";
}

/** Output read so far, giving up after a second. */
async function settled(text: Promise<string>): Promise<string> {
  return Promise.race([text, emptyAfter(1000)]);
}

/**
 * Resolve the command vector for the commander spawner. On Windows, chezmoi
 * installs `~/bin/herdr-new-worktree.ts` rather than a bare PATH executable, so
 * fall back to running it via `bun` (not `process.execPath`, which is
 * `toolkit.exe` in a compiled binary) when not on PATH.
 */
export function spawnerCommand(
  executable: string,
  options: {
    readonly platform?: NodeJS.Platform;
    readonly home?: string;
    readonly bunExecutable?: string;
    readonly which?: (name: string) => string | null;
  } = {},
): readonly string[] {
  const platform = options.platform ?? process.platform;
  const home = options.home ?? os.homedir();
  const which = options.which ?? ((name: string) => Bun.which(name));
  const hasSeparator = executable.includes("/") || executable.includes("\\");
  if (
    !hasSeparator &&
    platform === "win32" &&
    executable === "herdr-new-worktree" &&
    which(executable) === null
  ) {
    const bun = options.bunExecutable ?? which("bun") ?? "bun";
    return [
      bun,
      path.win32.join(home, "bin", "herdr-new-worktree.ts"),
      "--request-env",
    ];
  }
  return [executable, "--request-env"];
}

function startSpawner(executable: string, json: string) {
  return Bun.spawn([...spawnerCommand(executable)], {
    env: { ...Bun.env, [SPAWN_REQUEST_VARIABLE]: json },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
}

/**
 * Run `<executable> --request-env` with the request in its environment and
 * report whether it opened the session (exit 0).
 */
export function processSpawner(
  executable: string,
  options: { timeoutMs?: number } = {},
): Spawner {
  return async (request) => {
    let child: ReturnType<typeof startSpawner>;
    try {
      child = startSpawner(executable, JSON.stringify(request));
    } catch (error) {
      return {
        ok: false,
        error: `could not start ${executable}: ${error instanceof Error ? error.message : String(error)}`,
      };
    }
    const timeoutMs = options.timeoutMs ?? SPAWN_TIMEOUT_MS;
    const run = { timedOut: false };
    const timer = setTimeout(() => {
      run.timedOut = true;
      child.kill();
    }, timeoutMs);
    try {
      const stdout = new Response(child.stdout).text();
      const stderr = new Response(child.stderr).text();
      const code = await child.exited;
      // A grandchild can hold the pipes open after the spawner exits; never wait on it.
      const [out, err] = await Promise.all([settled(stdout), settled(stderr)]);
      if (code === 0 && !run.timedOut) return { ok: true };
      const detail = run.timedOut
        ? `timed out after ${String(timeoutMs / 1000)}s`
        : `exited ${String(code)}: ${lastLine(err) ?? lastLine(out) ?? "no output"}`;
      return {
        ok: false,
        error: `${path.basename(executable)} ${detail}`.slice(0, 1000),
      };
    } finally {
      clearTimeout(timer);
    }
  };
}
