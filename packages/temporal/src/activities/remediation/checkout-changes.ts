import {
  constants,
  lstat,
  mkdir,
  open,
  readlink,
  realpath,
  rm,
  type FileHandle,
} from "node:fs/promises";
import nodePath from "node:path";
import { ApplicationFailure } from "@temporalio/common";
import type { GitCommandRunner } from "#activities/scout/scout-season-refresh-git.ts";
import { isSafeRelativeRepoPath } from "./codex-pr-remediation-git.ts";

const MAX_FILE_BYTES = 16 * 1024 * 1024;
const REGULAR_FILE_MODES = new Set(["100644", "100755"]);

/** A change that cannot be published completely. The run has to stop. */
export class RemediationRefusedError extends Error {
  override name = "RemediationRefusedError";

  constructor(path: string, reason: string) {
    super(`Remediation stopped at ${JSON.stringify(path)}: ${reason}`);
  }
}

/** A refused proposal is final: the same agent turn is not paid for again. */
export function refusalFailure(
  error: unknown,
  failureTypePrefix: string,
): unknown {
  return error instanceof RemediationRefusedError
    ? ApplicationFailure.create({
        message: error.message,
        cause: error,
        nonRetryable: true,
        type: `${failureTypePrefix}Refused`,
      })
    : error;
}

export type RemediationCheckout = {
  /** Scratch directory of this checkout alone. */
  dir: string;
  repoDir: string;
  /** Runs Git and the GitHub CLI with this checkout's own home directory. */
  run: GitCommandRunner;
};

export type RemediationChange = {
  path: string;
  /** `undefined` deletes the file. */
  content: Uint8Array | undefined;
};

type StatusEntry = { index: string; worktree: string; path: string };

/**
 * Compare a work tree with the commit of a trusted checkout. Git runs in the
 * trusted checkout and uses its repository, so the configuration, hooks and
 * index of the inspected tree have no effect.
 */
async function readStatus(
  trusted: RemediationCheckout,
  workTree: string,
): Promise<StatusEntry[]> {
  const status = await trusted.run(
    [
      "git",
      "--no-optional-locks",
      `--git-dir=${nodePath.join(trusted.repoDir, ".git")}`,
      `--work-tree=${workTree}`,
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.fsmonitor=false",
      "status",
      "--porcelain=v1",
      "-z",
      "--untracked-files=all",
      "--no-renames",
    ],
    { cwd: trusted.repoDir, trimStdout: false },
  );
  return status
    .split("\0")
    .filter((entry) => entry.length > 3)
    .map((entry) => ({
      index: entry.slice(0, 1),
      worktree: entry.slice(1, 2),
      path: entry.slice(3),
    }));
}

function isOddPath(path: string): boolean {
  return (
    !isSafeRelativeRepoPath(path) ||
    path !== nodePath.posix.normalize(path) ||
    /[\\\p{Cc}\u{FFFD}]/u.test(path)
  );
}

function isMissing(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

/** Every directory above `path` has to be a real one of this work tree. */
async function hasRealParents(root: string, path: string): Promise<boolean> {
  let current = root;
  for (const segment of path.split("/").slice(0, -1)) {
    current = nodePath.join(current, segment);
    try {
      const info = await lstat(current);
      if (!info.isDirectory()) return false;
    } catch (error) {
      // A deletion can leave no directory behind.
      if (isMissing(error)) return true;
      throw error;
    }
  }
  return true;
}

async function readBaseMode(
  trusted: RemediationCheckout,
  path: string,
): Promise<string | undefined> {
  const entry = await trusted.run(
    ["git", "--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", path],
    { cwd: trusted.repoDir, trimStdout: false },
  );
  return entry === "" ? undefined : entry.split(" ", 1)[0];
}

/**
 * The path was checked before the file was opened. This shows that the open
 * file is the one at that path, whatever happened in between.
 */
async function isExpectedFile(
  file: FileHandle,
  expected: string,
): Promise<boolean> {
  if (process.platform === "linux") {
    return (await readlink(`/proc/self/fd/${String(file.fd)}`)) === expected;
  }
  const [opened, current, real] = await Promise.all([
    file.stat(),
    lstat(expected),
    realpath(expected),
  ]);
  return (
    real === expected &&
    opened.dev === current.dev &&
    opened.ino === current.ino
  );
}

async function readRegularFile(
  workTree: string,
  path: string,
  executable: boolean,
): Promise<Uint8Array> {
  const expected = nodePath.join(await realpath(workTree), path);
  const file = await open(
    expected,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    if (!(await isExpectedFile(file, expected))) {
      throw new RemediationRefusedError(path, "it moved while it was read");
    }
    const info = await file.stat();
    if (!info.isFile()) {
      throw new RemediationRefusedError(path, "it is not a regular file");
    }
    if (info.nlink !== 1) {
      throw new RemediationRefusedError(path, "it has more than one name");
    }
    if (((info.mode & 0o100) !== 0) !== executable) {
      throw new RemediationRefusedError(path, "its file mode is different");
    }
    if (info.size > MAX_FILE_BYTES) {
      throw new RemediationRefusedError(
        path,
        `it is too large (${String(info.size)} bytes)`,
      );
    }
    return new Uint8Array(await file.readFile());
  } finally {
    await file.close();
  }
}

async function readChange(
  trusted: RemediationCheckout,
  workTree: string,
  path: string,
): Promise<RemediationChange> {
  if (isOddPath(path)) {
    throw new RemediationRefusedError(path, "the path is not a plain one");
  }
  if (!(await hasRealParents(workTree, path))) {
    throw new RemediationRefusedError(
      path,
      "a directory above it is a link or a file",
    );
  }
  let info;
  try {
    info = await lstat(nodePath.join(workTree, path));
  } catch (error) {
    if (!isMissing(error)) throw error;
  }
  if (info !== undefined && !info.isFile()) {
    throw new RemediationRefusedError(path, "it is not a regular file");
  }
  const baseMode = await readBaseMode(trusted, path);
  if (baseMode !== undefined && !REGULAR_FILE_MODES.has(baseMode)) {
    throw new RemediationRefusedError(
      path,
      "it is not a regular file in the original commit",
    );
  }
  if (info === undefined) {
    if (baseMode === undefined) {
      throw new RemediationRefusedError(path, "it cannot be read");
    }
    return { path, content: undefined };
  }
  return {
    path,
    content: await readRegularFile(workTree, path, baseMode === "100755"),
  };
}

/**
 * Read the changes a work tree makes to allowed files. A change to an allowed
 * file that cannot be carried over stops the run, because a proposal without
 * it would be incomplete. `ignoredPaths` are changes outside the allowed set.
 */
export async function collectRemediationChanges(input: {
  trusted: RemediationCheckout;
  workTree: string;
  isAllowedPath: (path: string) => boolean;
}): Promise<{ changes: RemediationChange[]; ignoredPaths: string[] }> {
  const changes: RemediationChange[] = [];
  const ignoredPaths: string[] = [];
  const entries = await readStatus(input.trusted, input.workTree);
  for (const { path } of entries) {
    if (path.endsWith("/")) {
      throw new RemediationRefusedError(
        path,
        "it is a separate repository, so its files cannot be listed",
      );
    }
    if (input.isAllowedPath(path)) {
      changes.push(await readChange(input.trusted, input.workTree, path));
    } else {
      ignoredPaths.push(path);
    }
  }
  return {
    changes: changes.sort((left, right) => left.path.localeCompare(right.path)),
    ignoredPaths,
  };
}

/** Write changes to a trusted checkout that is still at the original commit. */
export async function applyRemediationChanges(
  repoDir: string,
  changes: readonly RemediationChange[],
): Promise<void> {
  for (const { path, content } of changes) {
    if (!(await hasRealParents(repoDir, path))) {
      throw new RemediationRefusedError(
        path,
        "a directory above it is a link or a file in the original commit",
      );
    }
    const target = nodePath.join(repoDir, path);
    if (content === undefined) {
      await rm(target);
    } else {
      await mkdir(nodePath.dirname(target), { recursive: true });
      await Bun.write(target, content);
    }
  }
}

function sameContent(
  left: Uint8Array | undefined,
  right: Uint8Array | undefined,
): boolean {
  return left === undefined || right === undefined
    ? left === right
    : Buffer.compare(left, right) === 0;
}

/** The files of `workTree` still have to be exactly the saved ones. */
export async function assertRemediationContents(
  trusted: RemediationCheckout,
  workTree: string,
  changes: readonly RemediationChange[],
): Promise<void> {
  for (const change of changes) {
    const current = await readChange(trusted, workTree, change.path);
    if (!sameContent(current.content, change.content)) {
      throw new RemediationRefusedError(
        change.path,
        "it is different from the checked contents",
      );
    }
  }
}

/** Just before the commit: the staged changes are the saved ones, and no more. */
export async function assertStagedRemediation(
  checkout: RemediationCheckout,
  changes: readonly RemediationChange[],
): Promise<void> {
  const expected = new Set(changes.map((change) => change.path));
  const entries = await readStatus(checkout, checkout.repoDir);
  for (const entry of entries) {
    if (!expected.delete(entry.path)) {
      throw new RemediationRefusedError(entry.path, "it was not checked");
    }
    if (entry.worktree !== " " || !"AMD".includes(entry.index)) {
      throw new RemediationRefusedError(entry.path, "it is not fully staged");
    }
  }
  const [missing] = expected;
  if (missing !== undefined) {
    throw new RemediationRefusedError(missing, "its change is not staged");
  }
  await assertRemediationContents(checkout, checkout.repoDir, changes);
}
