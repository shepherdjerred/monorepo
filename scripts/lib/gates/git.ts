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

async function deletedImports(tree: string, base: string, paths: string[]) {
  const args = [
    "--no-ext-diff",
    "--no-textconv",
    "--no-renames",
    "--no-color",
    "--diff-filter=MD",
    base,
    "HEAD",
    "--",
    ...paths,
  ];
  const diff = (...flags: string[]) =>
    gitText(tree, ["--literal-pathspecs", "diff", ...flags, ...args]);
  const stats = await diff("--numstat");
  let lines = 0;
  for (const row of stats.split("\n")) {
    const [added, removed] = row.split("\t");
    if (removed !== undefined && removed !== "-")
      lines += Number(added) + Number(removed);
  }
  if (lines === 0 || lines > 4096) return new Set<string>();
  return removedPaths(await diff("-U0", "--src-prefix=a/", "--dst-prefix=b/"));
}

function removedPaths(patch: string) {
  const candidates = new Set<string>();
  const retained = new Set<string>();
  let directory: string | undefined;
  for (const line of patch.split("\n")) {
    if (line.startsWith("diff --git ")) {
      const file = /^diff --git a\/([\w./-]+) b\//u.exec(line)?.[1];
      directory = file === undefined ? undefined : path.posix.dirname(file);
    }
    if (directory === undefined || !/^[+-]/u.test(line)) continue;
    const specifier =
      /\b(?:from\s+|import\s*(?:\(\s*)?)["'](\.\.?\/[\w./-]+\.tsx?)["']/u.exec(
        line,
      )?.[1];
    if (specifier !== undefined)
      (line.startsWith("-") ? candidates : retained).add(
        path.posix.join(directory, specifier),
      );
  }
  for (const file of retained) candidates.delete(file);
  return candidates;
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
  // Large rewrites stay with full CI. Bound patch size and workspace scans.
  if (paths.length === 0 || paths.length > 64) return [];
  const changed = new Set(files);
  const candidates = [...(await deletedImports(tree, base, paths))].filter(
    (file) => source(file, include) && !changed.has(file),
  );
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
