import { mkdir, mkdtemp } from "node:fs/promises";
import nodePath from "node:path";
import type { GitCommandRunner } from "#activities/scout/scout-season-refresh-git.ts";
import { remediationGitEnv } from "./codex-pr-remediation-git.ts";

export type RemediationCheckout = {
  /** Scratch directory of this checkout alone. */
  dir: string;
  repoDir: string;
  /** Runs Git and the GitHub CLI with this checkout's own home directory. */
  run: GitCommandRunner;
};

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
