import { z } from "zod";
import { capture } from "#lib/ci/process.ts";
import { readSpiceBranches, safeOrigin } from "./spice-state.ts";

const PROBE = "scripts/checks/system-budgets/drift.ts";
const report = z
  .object({
    workspace: z.string().regex(/^packages\/[a-z0-9-]+$/u),
    violations: z.array(z.string().regex(/^[a-zA-Z]+ [\d.]+ [<>] [\d.]+$/u)),
  })
  .nullable();

export class BudgetDriftError extends Error {}

/** The budget checker only needs the two Git revisions and local ownership. */
type Subject = {
  number: number;
  head: { ref: string; sha: string };
  base: { sha: string };
  draft?: boolean | undefined;
};

type Submission = {
  command: string;
  replay: boolean;
  incident?: string | undefined;
  head?: string | undefined;
  hubUrl?: string | undefined;
};

function sourceWorkspace(diff: string) {
  const files = diff
    .split("\0")
    .filter((s) => s !== "" && s !== ".cap-baseline.json");
  const workspace = /^(packages\/[a-z0-9-]+)\/src\//u.exec(files[0] ?? "")?.[1];
  return workspace !== undefined &&
    files.every((p) => p.startsWith(workspace + "/src/"))
    ? workspace
    : undefined;
}

function matchingRoot(current: string, head: Subject["head"]) {
  const [root, sha, ref] = current.trimEnd().split("\n");
  return sha === head.sha && ref === "refs/heads/" + head.ref
    ? root
    : undefined;
}

// Only the registered owner of the exact head may run a local check. There is
// no checkout, network fetch or dependency installation on a submitter’s behalf.
async function inspect(pull: Subject, signal: AbortSignal, cwd: string) {
  const { base, head } = pull;
  const env = {
    HOME: Bun.env["HOME"],
    PATH: Bun.env["PATH"],
    TMPDIR: Bun.env["TMPDIR"],
    GIT_NO_LAZY_FETCH: "1",
    GIT_NO_REPLACE_OBJECTS: "1",
    GIT_OPTIONAL_LOCKS: "0",
  };
  const git = (...args: string[]) =>
    capture(["git", "-C", cwd, ...args], signal, env);
  const current = await git(
    "rev-parse",
    "--show-toplevel",
    "HEAD",
    "--symbolic-full-name",
    "HEAD",
  );
  const root = matchingRoot(current, head);
  if (root === undefined || root === "") return null;
  const diff = (...args: string[]) =>
    git(
      "-C",
      root,
      "diff-tree",
      "-r",
      "-z",
      "--no-renames",
      "--name-only",
      ...args,
    );
  const common = await git("merge-base", "--all", base.sha, head.sha);
  const fork = common.trimEnd();
  if (fork === base.sha || !/^[a-f0-9]{40}$/u.test(fork)) return null;
  const workspace = sourceWorkspace(await diff(fork, head.sha, "--"));
  if (
    workspace === undefined ||
    (await diff(fork, base.sha, "--", workspace)) === ""
  )
    return null;

  // Ignore unsupported versions. Never run a new or changed checker from the PR.
  const origin = await git("remote", "get-url", "--all", "origin");
  const script = await git("-C", root, "ls-tree", base.sha, "--", PROBE);
  if (
    !safeOrigin.test(origin.trimEnd()) ||
    !script.startsWith("100644 blob ") ||
    (await diff(
      base.sha,
      head.sha,
      "--",
      "scripts/checks/system-budgets",
      "scripts/lib/gates/git.ts",
      "scripts/checks/check-directory-file-counts.ts",
      "packages/architecture",
    )) !== "" ||
    (await git("-C", root, "status", "--porcelain", "-z")) !== ""
  )
    return null;
  const branches = await readSpiceBranches(root, env);
  if (branches.get(head.ref)?.prNumber !== pull.number) return null;
  const output = await capture(
    [
      "bun",
      "--cwd=" + root,
      "--no-install",
      "--no-env-file",
      PROBE,
      base.sha,
      head.sha,
    ],
    signal,
    env,
  );
  const result = report.parse(JSON.parse(output));
  return result?.workspace === workspace ? result : null;
}

export function budgetProbe(
  options: Submission,
  signal: AbortSignal,
  cwd = process.cwd(),
) {
  if (
    options.command !== "submit" ||
    options.incident !== undefined ||
    options.replay ||
    options.hubUrl !== undefined
  )
    return;
  return async (pull: Subject) => {
    if (
      pull.draft === true ||
      (options.head !== undefined && options.head !== pull.head.sha)
    )
      return;
    const limit = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
    const result = await inspect(pull, limit, cwd).catch(() => {
      // An unavailable local history or tool must not block remote submission.
      signal.throwIfAborted();
      console.error(
        "toolkit: local budget preflight unavailable. Train CI still checks the full merge.",
      );
      return null;
    });
    signal.throwIfAborted();
    if (result === null || result.violations.length === 0) return;
    throw new BudgetDriftError(
      "PR #" +
        String(pull.number) +
        " not submitted. " +
        result.workspace +
        " exceeds its budget on main " +
        pull.base.sha.slice(0, 10) +
        " (" +
        result.violations.join(", ") +
        "). Restack with git-spice, run bun run check-system-budgets and address the violations before resubmitting.",
    );
  };
}
