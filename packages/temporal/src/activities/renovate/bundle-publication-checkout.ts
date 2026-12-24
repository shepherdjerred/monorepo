import { createHash } from "node:crypto";
import { writeFile } from "node:fs/promises";
import {
  createScratchWorkspace,
  isolatedRemediationCommandEnv,
  listDirtyRepoPaths,
} from "#activities/remediation/codex-pr-remediation-git.ts";
import {
  runCommand,
  type GitCommandRunner,
} from "#activities/scout/scout-season-refresh-git.ts";
import { isSafeBundlePath } from "./bundle-policy.ts";
import { readBundleDiff } from "./bundle-verify.ts";

type PublicationInput = {
  baseSha: string;
  patch: string;
  diffSha256: string;
  changedFiles: readonly string[];
  repoUrl: string;
  signal: AbortSignal;
};

function patchDigest(patch: string): string {
  return createHash("sha256").update(patch).digest("hex");
}

/**
 * Publication gets only a clean checkout of the verified base plus the verified
 * diff. The branch keeps that base even when main has moved on, so the commit
 * is the exact tree the receipt covers.
 */
export async function withRenovatePublicationCheckout<T>(
  input: PublicationInput,
  callback: (checkout: { repoDir: string; tempDir: string }) => Promise<T>,
): Promise<T> {
  input.signal.throwIfAborted();
  if (input.patch.length === 0 || patchDigest(input.patch) !== input.diffSha256)
    throw new Error("Verified Renovate patch digest does not match.");

  const expectedPaths = new Set(input.changedFiles);
  if (
    expectedPaths.size === 0 ||
    expectedPaths.size !== input.changedFiles.length ||
    input.changedFiles.some((file) => !isSafeBundlePath(file))
  ) {
    throw new Error("Invalid paths in verified Renovate publication request.");
  }

  const { repoDir, tempDir, cleanup } = await createScratchWorkspace(
    "renovate-publication",
  );
  try {
    const env = isolatedRemediationCommandEnv({
      HOME: tempDir,
      GIT_CONFIG_GLOBAL: "/dev/null",
      GIT_CONFIG_NOSYSTEM: "1",
      GIT_TERMINAL_PROMPT: "0",
    });
    const git: GitCommandRunner = (args, options) =>
      runCommand(args, { ...options, env, signal: input.signal });
    await git(
      ["git", "init", "--initial-branch=main", "--template=", "--", repoDir],
      { cwd: tempDir },
    );
    const inRepo = { cwd: repoDir };
    await git(["git", "config", "core.hooksPath", "/dev/null"], inRepo);
    await git(["git", "remote", "add", "origin", input.repoUrl], inRepo);
    await git(
      ["git", "fetch", "--depth", "1", "--no-tags", "origin", input.baseSha],
      {
        ...inRepo,
        redactOutput: true,
        operation: "renovate-publication-fetch",
      },
    );
    await git(["git", "checkout", "--detach", "FETCH_HEAD"], inRepo);
    const base = await git(["git", "rev-parse", "HEAD"], inRepo);
    if (base !== input.baseSha)
      throw new Error("Publication checkout has an unexpected base.");

    const patchPath = `${tempDir}/verified.patch`;
    await writeFile(patchPath, input.patch, { flag: "wx", mode: 0o600 });
    await git(
      ["git", "apply", "--binary", "--whitespace=nowarn", "--", patchPath],
      {
        cwd: repoDir,
        redactOutput: true,
        operation: "renovate-publication-apply",
      },
    );
    const actualPaths = await listDirtyRepoPaths(repoDir, git);
    if (
      actualPaths.length !== expectedPaths.size ||
      actualPaths.some((file) => !expectedPaths.has(file))
    ) {
      throw new Error(
        "Publication checkout paths differ from the verified Renovate paths.",
      );
    }

    const applied = await readBundleDiff(repoDir, actualPaths, git);
    if (applied !== input.patch || patchDigest(applied) !== input.diffSha256)
      throw new Error(
        "Publication checkout diff differs from the verified Renovate patch.",
      );

    input.signal.throwIfAborted();
    return await callback({ repoDir, tempDir });
  } finally {
    await cleanup();
  }
}
