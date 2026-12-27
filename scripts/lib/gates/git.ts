/** The commits gates judge: what is being pushed, merged with origin/main. */

import { run, runAllowExit, type RunOptions } from "../run.ts";

export async function gitText(
  cwd: string,
  args: readonly string[],
  env: RunOptions["env"] = {},
): Promise<string> {
  const result = await run(["git", ...args], {
    cwd,
    env,
    capture: true,
    echoCapturedStdout: false,
  });
  // The first byte of a NUL-delimited filename can itself be whitespace.
  return args.includes("-z") ? result.stdout : result.stdout.trim();
}

type Subject = {
  /** The commit to check out and judge. */
  readonly commit: string;
  /** What the changed-file gates compare it with. */
  readonly base: string;
  /** False when a conflict meant the branch is judged without main. */
  readonly merged: boolean;
};

/** `head` as a Merge Train would see it: merged with `main`. */
export async function subjectOf(
  root: string,
  main: string,
  head: string,
): Promise<Subject> {
  const merge = await runAllowExit(
    ["git", "merge-tree", "--write-tree", main, head],
    { cwd: root, capture: true, echoCapturedStdout: false },
  );
  // Exit 1 is a conflict; CI's merge-conflict check reports that on its own.
  if (merge.exitCode === 1) {
    const base = await gitText(root, ["merge-base", main, head]);
    return { commit: head, base, merged: false };
  }
  if (merge.exitCode !== 0) {
    throw new Error(`git merge-tree failed: ${merge.stderr.trim()}`);
  }
  const commit = await gitText(root, [
    "commit-tree",
    merge.stdout.trim().split("\n")[0] ?? "",
    "-p",
    main,
    "-p",
    head,
    "-m",
    "gates: merged with main",
  ]);
  return { commit, base: main, merged: true };
}
