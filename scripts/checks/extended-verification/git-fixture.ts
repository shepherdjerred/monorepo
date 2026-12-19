/**
 * A throwaway git repository for the extended-verification tests: a `main`
 * with one commit and helpers to write files and commit on a branch.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { hermeticGitEnv } from "../../lib/test-git.ts";

export type GitFixture = {
  readonly root: string;
  readonly git: (...args: string[]) => string;
  readonly put: (file: string, text: string) => Promise<void>;
  /** Commit everything with `message`; returns the new commit. */
  readonly commit: (message: string) => string;
  readonly remove: () => Promise<void>;
};

export async function createGitFixture(
  files: Readonly<Record<string, string>>,
): Promise<GitFixture> {
  const root = await mkdtemp(path.join(tmpdir(), "extended-verification-"));
  const env = hermeticGitEnv(root);
  const git = (...args: string[]): string => {
    const result = Bun.spawnSync(
      ["git", "-c", "commit.gpgsign=false", ...args],
      { cwd: root, env, stdout: "pipe", stderr: "pipe", windowsHide: true },
    );
    if (result.exitCode !== 0) {
      throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
    }
    return result.stdout.toString().trim();
  };
  const put = async (file: string, text: string): Promise<void> => {
    await mkdir(path.dirname(path.join(root, file)), { recursive: true });
    await writeFile(path.join(root, file), text);
  };
  const commit = (message: string): string => {
    git("add", "--all");
    git("commit", "--quiet", "--allow-empty", "-m", message);
    return git("rev-parse", "HEAD");
  };
  git("init", "--quiet", "--initial-branch=main");
  for (const [file, text] of Object.entries(files)) await put(file, text);
  commit("base");
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  return {
    root,
    git,
    put,
    commit,
    remove: () => rm(root, { recursive: true, force: true }),
  };
}
