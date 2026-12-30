import { runAllowExit } from "../../../../scripts/lib/run.ts";
import {
  ciImageSourceFingerprint,
  type CiImageDefinition,
} from "../build-ci-image-core.ts";
import {
  checkedOutSourceCommand,
  isCurrentSourceCandidate,
  type CiImagePinState,
} from "../update-ci-image-pin-core.ts";

export type GitCommandOutput = {
  readonly exitCode: number;
  readonly stdout: string;
  readonly stderr: string;
};

export function checkedOutRevisionCommitCommand(
  repository: string,
  revision: string,
): readonly string[] {
  return [
    "git",
    "-C",
    repository,
    "rev-parse",
    "--verify",
    "--quiet",
    `${revision}^{commit}`,
  ];
}

/**
 * `git cat-file --filters <rev>:<path>` exits 128 when `<path>` was deleted or
 * moved on `<rev>` (for example, `origin/main` dropped a Dockerfile input while
 * an older build was running). Treating that exact condition as a superseded
 * source lets the older candidate exit cleanly without crashing maintenance.
 */
export function isMissingGitPathResult(
  result: Pick<GitCommandOutput, "exitCode" | "stderr">,
): boolean {
  if (result.exitCode !== 128) {
    return false;
  }
  return (
    /fatal: path ['"].+['"] (?:does not exist in|exists on disk, but not in) /u.test(
      result.stderr,
    ) || /fatal: not a valid object name /iu.test(result.stderr)
  );
}

class MissingRevisionSourceError extends Error {
  constructor(path: string, revision: string) {
    super(`Source path ${path} does not exist in ${revision}`);
  }
}

/**
 * Computes the image's source fingerprint at `revision`, or returns `undefined`
 * when any input file no longer exists in `revision` (deleted or moved on
 * `origin/main`, meaning the candidate's source set is superseded). Fails loud
 * if `revision` itself cannot be resolved or git reports any other error.
 */
export async function sourceFingerprintAtRevisionWith(
  repository: string,
  definition: CiImageDefinition,
  revision: string,
  runGit: (command: readonly string[]) => Promise<GitCommandOutput>,
): Promise<string | undefined> {
  const commitCheck = await runGit(
    checkedOutRevisionCommitCommand(repository, revision),
  );
  if (commitCheck.exitCode !== 0) {
    const tail = commitCheck.stderr.trim();
    throw new Error(
      `Could not resolve revision ${revision} (exit ${commitCheck.exitCode.toString()})` +
        (tail === "" ? "" : `\n--- stderr (tail) ---\n${tail}`),
    );
  }
  try {
    const fingerprint = await ciImageSourceFingerprint(
      definition,
      async (sourcePath) => {
        const command = checkedOutSourceCommand(
          repository,
          revision,
          sourcePath,
        );
        const result = await runGit(command);
        if (result.exitCode === 0) {
          return new TextEncoder().encode(result.stdout);
        }
        if (isMissingGitPathResult(result)) {
          throw new MissingRevisionSourceError(sourcePath, revision);
        }
        const tail = result.stderr.trim();
        throw new Error(
          `Command failed (exit ${result.exitCode.toString()}): ${command.join(" ")}` +
            (tail === "" ? "" : `\n--- stderr (tail) ---\n${tail}`),
        );
      },
    );
    return `sha256:${fingerprint}`;
  } catch (error) {
    if (error instanceof MissingRevisionSourceError) {
      return undefined;
    }
    throw error;
  }
}

export async function sourceFingerprintAtRevision(
  cloneDir: string,
  definition: CiImageDefinition,
  revision: string,
  env: Record<string, string>,
): Promise<string | undefined> {
  return sourceFingerprintAtRevisionWith(
    cloneDir,
    definition,
    revision,
    (command) =>
      runAllowExit([...command], {
        env,
        capture: true,
        echoCapturedStdout: false,
      }),
  );
}

export function currentMainSourceFingerprint(
  state: CiImagePinState,
  mainSourceFingerprint: string | undefined,
): string | undefined {
  return mainSourceFingerprint !== undefined &&
    isCurrentSourceCandidate(state, mainSourceFingerprint)
    ? mainSourceFingerprint
    : undefined;
}
