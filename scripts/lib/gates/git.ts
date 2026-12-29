/** The commits gates judge: what is being pushed, merged with origin/main. */

import path from "node:path";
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

function source(file: string, include: (file: string) => boolean): boolean {
  return (
    /^[\w./-]+\.tsx?$/u.test(file) &&
    !file
      .split("/")
      .some((part) => part === "" || part === "." || part === "..") &&
    include(file)
  );
}

type ImportEdge = { file: string; target: string };
type ImportChange = "added" | "removed" | "dependency";
const relativeImport =
  /\b(?:from\s+|import\s*(?:\(\s*)?)["'](\.\.?\/[\w./-]+\.tsx?)["']/u;
// For top-level src files, #src/ and ./ both name a sibling.
const siblingImport =
  /\b(?:from\s+|import\s*(?:\(\s*)?)["'](?:#src|\.)\/([\w.-]+\.tsx?)["']/u;
const packageSource = /^packages\/([\w-]+)\/src\/[\w.-]+\.tsx?$/u;
const packageTest = /\.(?:test|spec)\.tsx?$/u;

// Large rewrites stay with full CI. Bound the paths before invoking Git
// and check the line count before asking it for patch text.
const MAX_IMPORT_FILES = 64;
const MAX_IMPORT_LINES = 4096;
const IMPORT_DIFF = [
  "--literal-pathspecs",
  "diff",
  "--no-ext-diff",
  "--no-textconv",
  "--no-renames",
  "--no-color",
];

async function importChanges(
  tree: string,
  base: string,
  paths: string[],
  direction: ImportChange,
) {
  if (paths.length === 0 || paths.length > MAX_IMPORT_FILES) return [];
  const args = [
    direction === "removed" ? "--diff-filter=MD" : "--diff-filter=AM",
    base,
    "HEAD",
    "--",
    ...paths,
  ];
  const diff = (...flags: string[]) =>
    gitText(tree, [...IMPORT_DIFF, ...flags, ...args]);
  const stats = await diff("--numstat");
  let lines = 0;
  for (const row of stats.split("\n")) {
    const [added, removed] = row.split("\t");
    if (removed !== undefined && removed !== "-")
      lines += Number(added) + Number(removed);
  }
  if (lines === 0 || lines > MAX_IMPORT_LINES) return [];
  return changedImports(
    await diff(
      direction === "removed" ? "-U0" : "-U3",
      "--src-prefix=a/",
      "--dst-prefix=b/",
    ),
    direction,
  );
}

// In a named import, even one value binding keeps the module at runtime.
function runtimeBindings(clause: string, bindings: string): string {
  const names = bindings
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  return names.length > 0 &&
    names.every((name) => /^type(?!\s+as\b)\s+\w/u.test(name))
    ? ""
    : clause;
}

function specifiers(block: string, side: string, direction: ImportChange) {
  // Knip counts type references too. Keep its original single-line scan.
  if (direction === "removed")
    return block
      .split("\n")
      .filter((line) => line.startsWith(side))
      .flatMap((line) => relativeImport.exec(line)?.slice(1) ?? []);

  // Reassemble each side separately so a multiline import can span context
  // lines, but cannot join fragments from two unrelated hunks.
  const pattern = direction === "dependency" ? siblingImport : relativeImport;
  const imports = new RegExp(pattern, "gu");
  return block
    .split(/^@@ .*$/mu)
    .slice(1)
    .flatMap((hunk) => {
      const code = hunk
        .split("\n")
        .filter((line) => line.startsWith(side) || line.startsWith(" "))
        .map((line) => line.slice(1))
        .join("\n")
        .replaceAll(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/gu, " ")
        .replaceAll(
          /\b(?:import|export)\s+type\s+(?:\{[^}]*\}|\*\s+as\s+[\w$]+|[\w$]+)\s+from\b/gu,
          " ",
        )
        .replaceAll(
          /\b(?:import|export)\s*\{([^{}]*)\}\s*from\b/gu,
          runtimeBindings,
        );
      return [...code.matchAll(imports)].flatMap((match) => match.slice(1));
    });
}

function changedImports(patch: string, direction: ImportChange) {
  const candidates = new Map<string, ImportEdge>();
  const retained = new Set<string>();
  for (const block of patch.split(/^diff --git /mu)) {
    const file = /^a\/([\w./-]+) b\//u.exec(block)?.[1];
    if (file === undefined) continue;
    const directory = path.posix.dirname(file);
    const targets = (side: string) =>
      specifiers(block, side, direction).map((name) =>
        path.posix.join(directory, name),
      );
    // A relocated import can expose code to a different test. Knip only
    // cares whether any file still references the target.
    const key = (target: string) =>
      direction === "removed" ? target : file + "\0" + target;
    for (const target of targets(direction === "removed" ? "-" : "+"))
      candidates.set(key(target), { file, target });
    for (const target of targets(direction === "removed" ? "+" : "-"))
      retained.add(key(target));
  }
  for (const key of retained) candidates.delete(key);
  return [...candidates.values()];
}

export async function addedScriptImports(
  tree: string,
  base: string,
  files: readonly string[],
) {
  const paths = files.filter((file) =>
    source(
      file,
      (name) => name.startsWith("scripts/") || name.startsWith("ci/scripts/"),
    ),
  );
  return importChanges(tree, base, paths, "added");
}

/** An existing module starts loading a newly added sibling in its workspace. */
export async function expandedWorkspaces(
  tree: string,
  base: string,
  files: readonly string[],
): Promise<string[]> {
  const paths = files.filter(
    (file) => packageSource.test(file) && !packageTest.test(file),
  );
  if (paths.length < 2 || paths.length > MAX_IMPORT_FILES) return [];
  const names = await gitText(tree, [
    ...IMPORT_DIFF,
    "--diff-filter=A",
    "--name-only",
    base,
    "HEAD",
    "--",
    ...paths,
  ]);
  if (names === "") return [];
  const added = new Set(names.split("\n"));
  const existing = paths.filter((file) => !added.has(file));
  const imports = await importChanges(tree, base, existing, "dependency");
  return imports
    .filter(({ target }) => added.has(target))
    .map(({ file }) => file.replace(packageSource, "@shepherdjerred/$1"));
}

/** Select Knip input only. A missing literal reference does not prove a file is unused. */
export async function removedImportTargets(
  tree: string,
  base: string,
  files: readonly string[],
  {
    workspaces,
    include,
  }: {
    workspaces: readonly { readonly directory: string }[];
    include: (file: string) => boolean;
  },
): Promise<{ directory: string; file: string }[]> {
  const paths = files.filter((file) => source(file, include));
  const removed = await importChanges(tree, base, paths, "removed");
  if (removed.length === 0) return [];
  const changed = new Set(files);
  const candidates = removed
    .map(({ target }) => target)
    .filter((file) => source(file, include) && !changed.has(file));
  if (candidates.length === 0 || candidates.length > 4) return [];
  const entries = await gitText(tree, [
    "--literal-pathspecs",
    "ls-tree",
    "-z",
    "HEAD",
    "--",
    ...candidates,
  ]);
  const nearest = [...workspaces].sort(
    (a, b) => b.directory.length - a.directory.length,
  );
  const targets = [];
  for (const entry of entries.split("\0")) {
    const file = /^100(?:644|755) blob [0-9a-f]+\t([\w./-]+)$/u.exec(
      entry,
    )?.[1];
    if (file === undefined) continue;
    const directory = nearest.find((w) =>
      file.startsWith(w.directory + "/"),
    )?.directory;
    if (directory === undefined) continue;
    // A basename collision just leaves the decision to full CI.
    const result = await runAllowExit(
      [
        "git",
        "--literal-pathspecs",
        "grep",
        "--quiet",
        "--threads=1",
        "--no-textconv",
        "-F",
        "-e",
        "/" + path.posix.basename(file),
        "HEAD",
        "--",
        directory,
      ],
      { cwd: tree },
    );
    if (result.exitCode === 1) targets.push({ directory, file });
    else if (result.exitCode !== 0)
      throw new Error("git grep failed: " + result.stderr.trim());
  }
  return targets;
}

export type Entry = { path: string; id: string; bytes: number };

// Read committed blobs in one batch. Never follow links, run filters, or
// inspect edited worktree files after a submit has pinned the merged tree.
export async function listEntries(tree: string, ref: string, paths: string[]) {
  const listing = await gitText(tree, [
    "--literal-pathspecs",
    "ls-tree",
    "-r",
    "-l",
    "-z",
    ref,
    "--",
    ...paths,
  ]);
  const files: Entry[] = [];
  for (const line of listing.split("\0")) {
    const match = /^100(?:644|755) blob ([0-9a-f]+) +(\d+)\t([\w./-]+)$/u.exec(
      line,
    );
    if (!match) continue;
    const [, id, bytes, name] = match;
    if (id !== undefined && name !== undefined) {
      files.push({ path: name, id, bytes: Number(bytes) });
    }
  }
  return files;
}

export async function readBlobs(tree: string, entries: Entry[]) {
  const child = Bun.spawn(["git", "cat-file", "--batch"], {
    cwd: tree,
    stdin: new Blob([entries.map((e) => e.id + "\n").join("")]),
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const [output, status] = await Promise.all([
    new Response(child.stdout).arrayBuffer(),
    child.exited,
  ]);
  if (status !== 0) throw new Error("git cat-file failed");
  const data = Buffer.from(output);
  const sources = new Map<Entry, string>();
  let start = 0;
  for (const entry of entries) {
    const header = data.indexOf(10, start);
    const end = header + 1 + entry.bytes;
    if (
      header === -1 ||
      data.toString("utf8", start, header) !==
        entry.id + " blob " + String(entry.bytes) ||
      data[end] !== 10
    ) {
      throw new Error("Unexpected Git blob response");
    }
    sources.set(entry, data.toString("utf8", header + 1, end));
    start = end + 1;
  }
  return (file: Entry) => {
    const text = sources.get(file);
    if (text === undefined) throw new Error("Missing requested Git blob");
    return text;
  };
}
