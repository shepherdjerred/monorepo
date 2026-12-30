/** What one change adds: source lines, workspaces and declarations. */

import { z } from "zod";
import { run } from "../../lib/run.ts";
import {
  isInScope,
  isTestPath,
  languageOfPath,
} from "../../tools/quality-ratchet-files.ts";
import { textAt } from "../../tools/change-scope.ts";
import { budgetOf, isCountedPath } from "../check-directory-file-counts.ts";
import { DECLARATIONS_DIR } from "./schema.ts";

type CommitRange = { readonly base: string; readonly head: string };

/** What a change adds is the difference between `base` and `head`. */
type ChangeRange = CommitRange & {
  /** The author's commits: in a Merge Train `base` and `head` are merges. */
  readonly own: CommitRange;
};

export type Change = ChangeRange & { readonly label: string };

type AddedLines = {
  readonly path: string;
  readonly added: number;
  readonly renamed: boolean;
};

export type DeclarationFile = { readonly path: string; readonly text: string };

export type DeclarationAge = {
  readonly path: string;
  readonly commitsBehindBase: number;
};

export type Measured = {
  readonly addedSourceLines: number;
  /** Counted files, most added lines first. */
  readonly files: readonly { path: string; added: number }[];
  readonly createdWorkspaces: readonly string[];
  readonly declarationsAtBase: readonly DeclarationFile[];
  readonly declarationsAtHead: readonly DeclarationFile[];
  /** Declarations the author started from and kept, so could have deleted. */
  readonly keptDeclarations: readonly string[];
  /** Commit distance on `base` since each kept declaration was introduced. */
  readonly keptDeclarationAges: readonly DeclarationAge[];
};

/** Support code that no test-file naming convention covers. */
const TEST_SUPPORT =
  /(?:^|\/)(?:testing|test-[^/]*|[^/]*fixtures?|e2e|testdata|__mocks__|[^/]*Tests)\/|[^/]*fixtures?\.[^./]+$/u;
const GENERATED_NAME = /\.generated\.[^/]+$|\.d\.[cm]?ts$/u;

/**
 * Whether added lines in `path` count: hand-written source in the languages the
 * directory limits count, plus Java and Kotlin, which those limits leave out.
 */
export function isLargeChangeSource(path: string): boolean {
  return (
    (isCountedPath(path) || languageOfPath(path) === "java") &&
    isInScope(path) &&
    !GENERATED_NAME.test(path) &&
    budgetOf(path) === "source" &&
    !isTestPath(path) &&
    !TEST_SUPPORT.test(path)
  );
}

/** Records of `git diff --numstat -M -z`. A binary file adds no lines. */
export function parseNumstat(output: string): AddedLines[] {
  const fields = output.split("\0");
  const records: AddedLines[] = [];
  let index = 0;
  while (index < fields.length) {
    const match = /^(\d+|-)\t(?:\d+|-)\t(.*)$/su.exec(fields[index] ?? "");
    index += 1;
    if (match === null) continue;
    let path = match[2] ?? "";
    // A rename leaves the path empty and puts the old and new paths next.
    const renamed = path === "";
    if (renamed) {
      path = fields[index + 1] ?? "";
      index += 2;
    }
    records.push({
      path,
      added: match[1] === "-" ? 0 : Number(match[1]),
      renamed,
    });
  }
  return records;
}

async function git(repoRoot: string, ...args: string[]): Promise<string> {
  const { stdout } = await run(["git", ...args], {
    cwd: repoRoot,
    capture: true,
    echoCapturedStdout: false,
  });
  return stdout;
}

async function workspacesAt(
  repoRoot: string,
  commit: string,
): Promise<string[]> {
  const manifest = await textAt(repoRoot, commit, "package.json");
  if (manifest === undefined)
    throw new Error(`No root package.json at ${commit}`);
  return z
    .object({ workspaces: z.array(z.string()) })
    .parse(JSON.parse(manifest)).workspaces;
}

async function declarationPaths(
  repoRoot: string,
  commit: string,
): Promise<string[]> {
  const names = ["ls-tree", "--name-only", "-z", commit];
  const listed = await git(repoRoot, ...names, "--", `${DECLARATIONS_DIR}/`);
  return listed.split("\0").filter((path) => path.endsWith(".json"));
}

async function declarationsAt(
  repoRoot: string,
  commit: string,
): Promise<DeclarationFile[]> {
  const paths = await declarationPaths(repoRoot, commit);
  return Promise.all(
    paths.map(async (path) => ({
      path,
      text: await git(repoRoot, "show", `${commit}:${path}`),
    })),
  );
}

async function declarationAgeOnBase(
  repoRoot: string,
  base: string,
  filePath: string,
): Promise<DeclarationAge | undefined> {
  const introducedOutput = await git(
    repoRoot,
    "log",
    "--diff-filter=A",
    "-n",
    "1",
    "--format=%H",
    base,
    "--",
    filePath,
  );
  const introduced = introducedOutput.trim();
  if (introduced === "") return undefined;
  const countOutput = await git(
    repoRoot,
    "rev-list",
    "--count",
    `${introduced}..${base}`,
  );
  const commitsBehindBase = Number(countOutput.trim());
  return Number.isFinite(commitsBehindBase)
    ? { path: filePath, commitsBehindBase }
    : undefined;
}

export async function measureChange(
  repoRoot: string,
  { base, head, own }: ChangeRange,
): Promise<Measured> {
  // -l0 lifts Git's limit on rename detection: past it, a large move would
  // count as new source.
  // Use CI's diff algorithm even on machines configured for histogram.
  const numstat = [
    "diff",
    "--diff-algorithm=myers",
    "--numstat",
    "-M",
    "-l0",
    "--no-ext-diff",
    "-z",
  ];
  const records = parseNumstat(await git(repoRoot, ...numstat, base, head));
  const files = records
    .filter(({ path, added }) => added > 0 && isLargeChangeSource(path))
    .map(({ path, added }) => ({ path, added }))
    .toSorted((left, right) => right.added - left.added);
  const before = new Set(await workspacesAt(repoRoot, base));
  const moved = new Set(
    records.filter(({ renamed }) => renamed).map(({ path }) => path),
  );
  const after = await workspacesAt(repoRoot, head);
  const declarationsAtHead = await declarationsAt(repoRoot, head);
  const started = await declarationPaths(repoRoot, own.base);
  const finished = await declarationPaths(repoRoot, own.head);
  const keptDeclarations = declarationsAtHead
    .map(({ path }) => path)
    .filter((path) => started.includes(path) && finished.includes(path));
  const rawDeclarationAges = await Promise.all(
    keptDeclarations.map((path) => declarationAgeOnBase(repoRoot, base, path)),
  );
  const keptDeclarationAges = rawDeclarationAges.flatMap((entry) =>
    entry === undefined ? [] : [entry],
  );
  return {
    addedSourceLines: files.reduce((total, { added }) => total + added, 0),
    files,
    createdWorkspaces: after
      .filter(
        (workspace) =>
          !before.has(workspace) && !moved.has(`${workspace}/package.json`),
      )
      .toSorted(),
    declarationsAtBase: await declarationsAt(repoRoot, base),
    declarationsAtHead,
    keptDeclarations,
    keptDeclarationAges,
  };
}
