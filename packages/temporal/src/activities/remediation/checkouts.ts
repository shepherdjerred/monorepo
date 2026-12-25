import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  realpath,
} from "node:fs/promises";
import nodePath from "node:path";
import { z } from "zod/v4";
import { rootInstallWithoutHooks } from "#activities/bot-clone.ts";
import { generatedTextPaths } from "#activities/scout/scout-generated-preflight.ts";
import type { GitCommandRunner } from "#activities/scout/scout-season-refresh-git.ts";
import {
  applyRemediationChanges,
  assertRemediationContents,
  collectRemediationChanges,
  RemediationRefusedError,
  type RemediationChange,
  type RemediationCheckout,
} from "./checkout-changes.ts";
import {
  formatRemediationFiles,
  isolatedRemediationCommandEnv,
  remediationGitEnv,
} from "./codex-pr-remediation-git.ts";

export type RemediationCommands = {
  tempDir: string;
  commandRunner: GitCommandRunner;
  sourceEnv: Readonly<Record<string, string | undefined>>;
};

/**
 * A command gets only the variables Git needs. What the caller passes for one
 * command, such as a token, reaches that command and no other.
 */
export async function createRemediationGitRunner(
  dir: string,
  commands: RemediationCommands,
): Promise<GitCommandRunner> {
  const home = nodePath.join(dir, "home");
  await mkdir(home, { recursive: true });
  return (command, options) =>
    commands.commandRunner(command, {
      ...options,
      env: remediationGitEnv(home, options.env, commands.sourceEnv),
    });
}

/** A new checkout of exactly `baseSha`, fetched from the remote. */
export async function createRemediationCheckout(
  input: RemediationCommands & {
    label: string;
    repoUrl: string;
    baseSha: string;
  },
): Promise<RemediationCheckout> {
  if (!/^[0-9a-f]{40}$/u.test(input.baseSha)) {
    throw new Error("The base of a remediation checkout must be a full SHA");
  }
  const dir = await mkdtemp(nodePath.join(input.tempDir, `${input.label}-`));
  const repoDir = nodePath.join(dir, "monorepo");
  await mkdir(repoDir);
  const run = await createRemediationGitRunner(dir, input);
  const options = { cwd: repoDir };
  await run(["git", "init", "--quiet", "--initial-branch=main"], options);
  await run(["git", "remote", "add", "origin", input.repoUrl], options);
  await run(
    [
      "git",
      "fetch",
      "--quiet",
      "--depth",
      "1",
      "--no-tags",
      "origin",
      `+${input.baseSha}:refs/remotes/origin/main`,
    ],
    { ...options, redactOutput: true, operation: "remediation-base-fetch" },
  );
  await run(
    ["git", "checkout", "--quiet", "--no-track", "-B", "main", input.baseSha],
    options,
  );
  const head = await run(["git", "rev-parse", "HEAD"], options);
  if (head !== input.baseSha) {
    throw new Error(`Remediation checkout is at ${head}, not ${input.baseSha}`);
  }
  return { dir, repoDir, run };
}

const SCANS = 50;
const SCAN_INTERVAL_MS = 100;
/** A process that ended while it was read. */
const GONE = new Set(["EINVAL", "ENOENT", "ESRCH"]);
/** Processes of other users keep their directory private. */
const GONE_OR_PRIVATE = new Set([...GONE, "EACCES", "EPERM"]);

const ErrorCodeSchema = z.object({ code: z.string() });

function hasCode(error: unknown, codes: ReadonlySet<string>): boolean {
  const parsed = ErrorCodeSchema.safeParse(error);
  return parsed.success && codes.has(parsed.data.code);
}

async function usesCheckout(
  processDir: string,
  repoDir: string,
): Promise<boolean> {
  try {
    // The sandbox mounts the checkout for each of its processes. A process
    // cannot leave its sandbox, and this list needs no permission to read.
    const mounts = await readFile(`${processDir}/mountinfo`, "utf8");
    if (mounts.split(/\s/u).includes(repoDir)) return true;
  } catch (error) {
    if (hasCode(error, GONE)) return false;
    throw error;
  }
  try {
    const cwd = await readlink(`${processDir}/cwd`);
    return cwd === repoDir || cwd.startsWith(`${repoDir}/`);
  } catch (error) {
    if (hasCode(error, GONE_OR_PRIVATE)) return false;
    throw error;
  }
}

/** Kill what one scan finds, and return how many processes that was. */
async function killAgentProcesses(
  procDir: string,
  repoDir: string,
  kill: (pid: number) => void,
): Promise<number> {
  const entries = await readdir(procDir);
  const pids = entries
    .filter((name) => /^\d+$/u.test(name))
    .map(Number)
    .filter((pid) => pid !== process.pid);
  let found = 0;
  for (const pid of pids) {
    const processDir = nodePath.join(procDir, String(pid));
    if (!(await usesCheckout(processDir, repoDir))) continue;
    found += 1;
    try {
      kill(pid);
    } catch (error) {
      if (!hasCode(error, GONE)) throw error;
    }
  }
  return found;
}

/**
 * End every process that still uses an agent's checkout. A command can leave a
 * detached child behind, and nothing may change the files once they are read.
 * Other jobs share the worker's user, so the checkout identifies the process.
 */
export async function stopAgentProcesses(
  repoDir: string,
  procDir = "/proc",
  kill = (pid: number): void => {
    process.kill(pid, "SIGKILL");
  },
): Promise<void> {
  if (procDir === "/proc" && process.platform !== "linux") return;
  let cleanScans = 0;
  for (let scan = 0; scan < SCANS; scan += 1) {
    // A process can start another one during a scan, so one is not enough.
    if ((await killAgentProcesses(procDir, repoDir, kill)) === 0) {
      cleanScans += 1;
      if (cleanScans === 2) return;
    } else {
      cleanScans = 0;
      await Bun.sleep(SCAN_INTERVAL_MS);
    }
  }
  throw new Error("Processes of the remediation agent are still running");
}

/**
 * Run an agent's turn, then end what still uses its checkout, whatever the
 * outcome. An error from the turn itself is the one the caller gets.
 */
export async function runTurnInCheckout<T>(
  repoDir: string,
  turn: () => Promise<T>,
  stop = stopAgentProcesses,
): Promise<T> {
  let outcome: T;
  try {
    outcome = await turn();
  } catch (turnError: unknown) {
    try {
      await stop(await realpath(repoDir));
    } catch (error: unknown) {
      console.error(
        JSON.stringify({
          level: "error",
          component: "agent-checkout",
          msg: "Could not end the processes of a failed agent turn",
          repoDir,
          error: error instanceof Error ? error.message : String(error),
        }),
      );
    }
    throw turnError;
  }
  await stop(await realpath(repoDir));
  return outcome;
}

type CheckSpec<TVerification> = {
  callSite: string;
  autoMerge: boolean;
  formatFiles?: boolean;
  isAllowedPath: (path: string) => boolean;
  verifyAndFilter: (
    repoDir: string,
    changedFiles: string[],
    context: { signal: AbortSignal; commandRunner: GitCommandRunner },
  ) => Promise<TVerification>;
};

/**
 * Install the formatter, write the changes, then format them. The install
 * comes first, so the formatter and its settings are those of the original
 * commit whatever the changes contain.
 */
async function applyFormatted(
  checkout: RemediationCheckout,
  commands: RemediationCommands,
  changes: readonly RemediationChange[],
  formatFiles: boolean,
): Promise<void> {
  const changedFiles = changes.map((change) => change.path);
  if (!formatFiles || generatedTextPaths(changedFiles).length === 0) {
    await applyRemediationChanges(checkout.repoDir, changes);
    return;
  }
  const install = (
    command: string[],
    options: { cwd: string; env?: Record<string, string | undefined> },
  ): Promise<string> =>
    commands.commandRunner(command, {
      cwd: options.cwd,
      env: isolatedRemediationCommandEnv(options.env, commands.sourceEnv),
    });
  await rootInstallWithoutHooks(checkout.repoDir, install);
  await applyRemediationChanges(checkout.repoDir, changes);
  await formatRemediationFiles({
    repoDir: checkout.repoDir,
    changedFiles,
    commandRunner: checkout.run,
  });
}

/**
 * Take the allowed file changes out of the agent's checkout, then format and
 * verify them in a new checkout of the same commit. The result holds the
 * contents as they were before the verification ran.
 */
export async function checkAgentChanges<
  TVerification extends { verifiedFiles: string[] },
>(
  input: RemediationCommands & {
    agentRepoDir: string;
    repoUrl: string;
    baseSha: string;
    spec: CheckSpec<TVerification>;
    signal: AbortSignal;
  },
): Promise<{
  verification: TVerification;
  changes: RemediationChange[];
}> {
  input.signal.throwIfAborted();
  const { isAllowedPath } = input.spec;
  const checkout = await createRemediationCheckout({
    ...input,
    label: "check",
  });
  const { repoDir } = checkout;
  const proposed = await collectRemediationChanges({
    trusted: checkout,
    workTree: input.agentRepoDir,
    isAllowedPath,
  });
  if (proposed.ignoredPaths.length > 0) {
    console.warn(
      JSON.stringify({
        level: "warning",
        component: input.spec.callSite,
        msg: "Remediation left out changes to files it may not edit",
        count: proposed.ignoredPaths.length,
        paths: proposed.ignoredPaths.slice(0, 20),
      }),
    );
  }
  const deletion = proposed.changes.find(
    ({ content }) => content === undefined,
  );
  if (deletion !== undefined && input.spec.autoMerge) {
    throw new RemediationRefusedError(
      deletion.path,
      "it was deleted, and this job can merge its own PR",
    );
  }
  await applyFormatted(
    checkout,
    input,
    proposed.changes,
    input.spec.formatFiles ?? true,
  );
  input.signal.throwIfAborted();
  const formatted = await collectRemediationChanges({
    trusted: checkout,
    workTree: repoDir,
    isAllowedPath,
  });
  const proposedPaths = new Set(proposed.changes.map((change) => change.path));
  const unexpected = [
    ...formatted.ignoredPaths,
    ...formatted.changes.map((change) => change.path),
  ].find((path) => !proposedPaths.has(path));
  if (unexpected !== undefined) {
    throw new RemediationRefusedError(
      unexpected,
      "it changed although the proposal does not contain it",
    );
  }

  let verification: TVerification;
  try {
    verification = await input.spec.verifyAndFilter(
      repoDir,
      formatted.changes.map((change) => change.path),
      { signal: input.signal, commandRunner: checkout.run },
    );
  } finally {
    // Nothing may still use this checkout when the publishing starts.
    await stopAgentProcesses(repoDir);
  }
  input.signal.throwIfAborted();
  const verified = new Set(verification.verifiedFiles);
  const changes = formatted.changes.filter((change) =>
    verified.has(change.path),
  );
  if (changes.length !== verified.size) {
    throw new Error("Verification returned a file that was not changed");
  }
  await assertRemediationContents(checkout, repoDir, changes);
  return { verification, changes };
}
