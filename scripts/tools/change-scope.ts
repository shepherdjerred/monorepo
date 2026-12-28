/**
 * What a change touches, for diff-scoped ratchets: the files that differ
 * between the working tree and its merge base, and the ratchet's baseline as
 * committed at that base.
 *
 * The base is Woodpecker's `CI_CHANGED_BASE` (a PR's merge base with its
 * target branch, or on main the last verified commit), else `origin/main` --
 * the same resolution as `scripts/checks/ci/check-version-catalog-compat.ts`
 * and `scripts/lib/delivery/immutable-revisions.ts`. Unlike those, a base
 * that cannot be resolved throws: it must never pass as a change that touches
 * nothing.
 */

import { run, runAllowExit } from "../lib/run.ts";
import {
  parseBaseline,
  type Baseline,
  type ChangeScope,
} from "./value-ratchet.ts";

export type Environment = Readonly<Record<string, string | undefined>>;

/** `CI_CHANGED_BASE` when set, else `origin/main`. */
function changeBaseRef(env: Environment): string {
  const requested = env["CI_CHANGED_BASE"]?.trim();
  return requested !== undefined && requested !== ""
    ? requested
    : "origin/main";
}

async function gitOutput(repoRoot: string, args: string[]): Promise<string> {
  const result = await run(["git", ...args], {
    cwd: repoRoot,
    capture: true,
    echoCapturedStdout: false,
  });
  return result.stdout;
}

/** The merge base of HEAD with the change base ref; throws when unresolvable. */
export async function resolveChangeBase(
  name: string,
  repoRoot: string,
  env: Environment,
): Promise<string> {
  const ref = changeBaseRef(env);
  const result = await runAllowExit(["git", "merge-base", ref, "HEAD"], {
    cwd: repoRoot,
    capture: true,
    echoCapturedStdout: false,
  });
  const base = result.stdout.trim();
  if (base === "" || result.exitCode !== 0) {
    throw new Error(
      `${name}: cannot resolve the change base: \`git merge-base ${ref} HEAD\` failed (exit ${String(result.exitCode)}). Fetch ${ref}, set CI_CHANGED_BASE to the base commit, or judge the whole tree with --all.`,
    );
  }
  return base;
}

/**
 * Files that differ between the working tree and `base`: committed, staged,
 * unstaged and new untracked files alike. Renames are split, so the old path
 * counts as changed along with the new one.
 */
export async function changedFiles(
  repoRoot: string,
  base: string,
  paths: readonly string[] = [],
): Promise<Set<string>> {
  const output = await gitOutput(repoRoot, [
    "diff",
    "--name-only",
    "--no-renames",
    "-z",
    base,
    "--",
    ...paths,
  ]);
  const untracked = await gitOutput(repoRoot, [
    "ls-files",
    "--others",
    "--exclude-standard",
    "-z",
    "--",
    ...paths,
  ]);
  return new Set(
    `${output}${untracked}`.split("\0").filter((file) => file !== ""),
  );
}

/**
 * A file's text at `commit`, or undefined when it did not exist there. Any
 * other failure to read it throws.
 */
export async function textAt(
  repoRoot: string,
  commit: string,
  file: string,
): Promise<string | undefined> {
  const listed = await gitOutput(repoRoot, [
    "ls-tree",
    "--name-only",
    commit,
    "--",
    file,
  ]);
  return listed.trim() === ""
    ? undefined
    : gitOutput(repoRoot, ["show", `${commit}:${file}`]);
}

/** The baseline committed at `base`, or undefined when `base` predates it. */
async function baselineAt(
  repoRoot: string,
  base: string,
  baselineFile: string,
): Promise<Baseline | undefined> {
  const text = await textAt(repoRoot, base, baselineFile);
  return text === undefined ? undefined : parseBaseline(JSON.parse(text));
}

type ChangeScopeOptions = {
  /** Ratchet name, for error messages. */
  name: string;
  repoRoot: string;
  env: Environment;
  /** Baseline path relative to `repoRoot`. */
  baselineFile: string;
};

/** What the working tree changes relative to its merge base. */
export async function resolveChangeScope(
  options: ChangeScopeOptions,
): Promise<ChangeScope> {
  const base = await resolveChangeBase(
    options.name,
    options.repoRoot,
    options.env,
  );
  return {
    base,
    groups: await changedFiles(options.repoRoot, base),
    baseBaseline: await baselineAt(
      options.repoRoot,
      base,
      options.baselineFile,
    ),
  };
}
