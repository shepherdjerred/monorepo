/**
 * The repository's cheap gates, run on each branch tip a submit is about to
 * push. A repository without a `gates` script has none.
 */

import { Database, SQLiteError } from "bun:sqlite";
import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";
import { z } from "zod";
import { isProcessAliveByKillZero } from "#lib/tend/process-probe.ts";
import type { createBaseIo } from "./merge.ts";
import { readSpiceBranches } from "./spice-state.ts";

type SubmitMember = { branch: string; base: string; pr: number | undefined };

/** Recheck the bases under the lock. A null result refuses the push. */
export type GatesRunner = (
  root: string,
  branch: string,
  current: () => Promise<readonly SubmitMember[] | null>,
) => Promise<number | null>;

/** The parts of a parsed submit that decide what git-spice will refuse. */
type Submit = {
  readonly repoCwd: string;
  readonly updateOnly: boolean;
  readonly fullArgs: readonly string[];
};

const ManifestSchema = z.looseObject({
  scripts: z.record(z.string(), z.string()).optional(),
});

/** After this long a recorded pid is taken to belong to some other process. */
const LEFTOVER_LIMIT_MS = 30 * 60_000;

const RunningSchema = z.object({
  pid: z.number().int(),
  startedAt: z.number(),
});

/** Whether gates whose submit was killed are still running. */
async function leftoverRuns(record: string): Promise<boolean> {
  const file = Bun.file(record);
  if (!(await file.exists())) return false;
  let json: unknown;
  try {
    json = await file.json();
  } catch {
    return false; // The submit was killed while writing it.
  }
  const running = RunningSchema.safeParse(json);
  return (
    running.success &&
    Date.now() - running.data.startedAt < LEFTOVER_LIMIT_MS &&
    isProcessAliveByKillZero(running.data.pid)
  );
}

function tryLock(lock: Database): boolean {
  try {
    lock.run("BEGIN EXCLUSIVE");
    return true;
  } catch (error) {
    if (error instanceof SQLiteError && error.code === "SQLITE_BUSY") {
      return false;
    }
    throw error;
  }
}

/**
 * Runs `start` while no other submit on this machine runs its gates. The lock
 * is an open SQLite transaction, which the operating system ends if this
 * process dies. The gates can outlive a killed submit, so their pid is kept
 * beside it and the next submit waits for that process too. `start` runs once
 * the wait is over, and returns null to run nothing.
 */
export async function runGatesAlone(
  directory: string,
  start: () => Promise<{
    readonly pid: number;
    readonly exited: Promise<number>;
  } | null>,
  log: (line: string) => void,
  pollMs = 1000,
): Promise<number | null> {
  await mkdir(directory, { recursive: true });
  const record = path.join(directory, "running.json");
  const lock = new Database(path.join(directory, "lock.sqlite"));
  try {
    lock.run("PRAGMA busy_timeout = 0");
    let locked = tryLock(lock);
    if (!locked || (await leftoverRuns(record))) {
      log("toolkit: waiting for another submit's gates on this machine");
    }
    while (!locked || (await leftoverRuns(record))) {
      await Bun.sleep(pollMs);
      locked ||= tryLock(lock);
    }
    const gates = await start();
    if (gates === null) return null;
    await Bun.write(
      record,
      JSON.stringify({ pid: gates.pid, startedAt: Date.now() }),
    );
    const code = await gates.exited;
    await rm(record, { force: true });
    return code;
  } finally {
    lock.close();
  }
}

const runRepositoryGates: GatesRunner = async (root, branch, current) =>
  runGatesAlone(
    path.join(
      Bun.env["XDG_CACHE_HOME"] ?? path.join(homedir(), ".cache"),
      "toolkit",
      "push-gates",
    ),
    async () => {
      const members = await current();
      if (members === null) return null;
      const args =
        members.length === 0
          ? ["gates", "--", "--ref", branch]
          : [
              "gates:submit",
              "--",
              "--ref",
              `refs/heads/${branch}`,
              "--members",
              JSON.stringify(members),
            ];
      return Bun.spawn(["bun", "run", ...args], {
        cwd: root,
        stdin: "ignore",
        stdout: "inherit",
        stderr: "inherit",
        windowsHide: true,
      });
    },
    (line) => {
      console.error(line);
    },
  );

async function isAncestor(
  io: ReturnType<typeof createBaseIo>,
  cwd: string,
  branch: string,
  other: string,
): Promise<boolean> {
  const args = ["merge-base", "--is-ancestor", branch, other];
  const result = await io.runGit(args, cwd);
  return result.exitCode === 0;
}

/**
 * The targets no other target contains: their gates cover the rest. Of several
 * branches on one commit, the first stands for all.
 */
async function tips(
  io: ReturnType<typeof createBaseIo>,
  cwd: string,
  targets: readonly string[],
): Promise<string[]> {
  const contained: boolean[] = [];
  for (const [index, branch] of targets.entries()) {
    let covered = false;
    for (const [otherIndex, other] of targets.entries()) {
      if (covered || otherIndex === index) continue;
      if (!(await isAncestor(io, cwd, branch, other))) continue;
      covered =
        otherIndex < index || !(await isAncestor(io, cwd, other, branch));
    }
    contained.push(covered);
  }
  return targets.filter((_, index) => contained[index] === false);
}

/**
 * Reports the first target that is not on top of its base. git-spice refuses to
 * push it, but only after the gates, so this asks the same question first.
 */
async function checkBases(
  io: ReturnType<typeof createBaseIo>,
  submit: Submit,
  targets: readonly string[],
  includeMembers: boolean,
): Promise<SubmitMember[] | null> {
  const force = submit.fullArgs.includes("--force");
  const members: SubmitMember[] = [];
  const branches = await readSpiceBranches(submit.repoCwd, io.env);
  for (const branch of targets) {
    const { baseName, prNumber } = branches.get(branch) ?? {};
    // git-spice skips these instead of pushing them.
    if (prNumber === undefined && submit.updateOnly) continue;
    if (baseName === undefined && !includeMembers) continue;
    if (baseName === undefined) {
      io.writeStderr(
        `ERROR toolkit: cannot determine the git-spice base of ${branch}; nothing was pushed.`,
      );
      return null;
    }
    members.push({ branch, base: baseName, pr: prNumber });
    if (force) continue;
    const refs = [`refs/heads/${baseName}`, `refs/heads/${branch}`];
    const args = ["merge-base", "--is-ancestor", ...refs];
    const { exitCode } = await io.runGit(args, submit.repoCwd);
    // 1 means "not an ancestor". Any other failure is git-spice's to judge.
    if (exitCode !== 1) continue;
    io.writeStderr(
      `ERROR toolkit: ${branch} needs to be restacked onto ${baseName}; no gates were run and nothing was pushed. Run: toolkit git-spice branch restack --branch=${branch}`,
    );
    return null;
  }
  return includeMembers ? members : [];
}

/** 0 when the push may go ahead. */
export async function runPushGates(
  io: ReturnType<typeof createBaseIo>,
  submit: Submit,
  targets: readonly string[],
  run: GatesRunner = runRepositoryGates,
): Promise<number> {
  const cwd = submit.repoCwd;
  const top = await io.runGit(["rev-parse", "--show-toplevel"], cwd);
  if (top.exitCode !== 0) return 0;
  const root = top.stdout.trim();
  const manifest = Bun.file(path.join(root, "package.json"));
  if (!(await manifest.exists())) return 0;
  const { scripts } = ManifestSchema.parse(await manifest.json());
  if (scripts?.["gates"] === undefined) return 0;
  if ((await checkBases(io, submit, targets, false)) === null) return 1;
  // The first tip checks every submitted member, including shared ancestors.
  const branches = await tips(io, cwd, targets);
  for (const [index, branch] of branches.entries()) {
    const include = index === 0 && scripts["gates:submit"] !== undefined;
    const code = await run(root, branch, () =>
      checkBases(io, submit, targets, include),
    );
    if (code === null) return 1;
    if (code !== 0) {
      io.writeStderr(
        `ERROR toolkit: gates failed on ${branch}; nothing was pushed. Fix the failures above, commit, and submit again.`,
      );
      return code;
    }
  }
  return 0;
}
