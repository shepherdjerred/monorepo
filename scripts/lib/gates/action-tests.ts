import { browserActions, copyLiterals } from "./action-copy.ts";
import { gitText } from "./git.ts";

type Entry = { path: string; id: string; bytes: number };

// Read committed blobs in one batch. Never follow links, run filters, or
// inspect edited worktree files after a submit has pinned the merged tree.
async function listEntries(tree: string, ref: string, paths: string[]) {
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
    const [, id, bytes, path] = match;
    if (id !== undefined && path !== undefined) {
      files.push({ path, id, bytes: Number(bytes) });
    }
  }
  return files;
}

async function readBlobs(tree: string, entries: Entry[]) {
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
    const source = sources.get(file);
    if (source === undefined) throw new Error("Missing requested Git blob");
    return source;
  };
}

/** Advisory only. A matching label could still come from another module. */
export async function changedActionTests(
  tree: string,
  {
    base,
    paths,
    directory,
    head = "HEAD",
  }: {
    base: string;
    paths: string[];
    directory: string;
    head?: string;
  },
): Promise<string[]> {
  const e2e = directory + "/e2e";
  const previous = await listEntries(tree, base, paths);
  if (previous.length === 0) return [];
  const next = await listEntries(tree, head, [...paths, e2e]);
  const specs = next.filter(
    (e) => e.path.startsWith(e2e + "/") && e.path.endsWith(".spec.ts"),
  );
  if (specs.length === 0) return [];
  const current = next.filter((e) => paths.includes(e.path));
  const all = [...previous, ...current, ...specs];
  if (
    all.length > 192 ||
    all.reduce((n, e) => n + e.bytes, 0) > 3 * 1024 * 1024
  )
    return [];
  const source = await readBlobs(tree, all);
  const labels = (files: Entry[]) =>
    new Set(files.flatMap((e) => [...copyLiterals(e.path, source(e))]));
  const old = labels(previous);
  const now = labels(current);
  const removed = [...old].filter((s) => !now.has(s));
  if (removed.length === 0) return [];
  const remaining = [...now];
  const results = new Set<string>();
  for (const spec of specs) {
    for (const action of browserActions(spec.path, source(spec))) {
      const matches = (label: string) =>
        action.prefix ? label.startsWith(action.label) : label === action.label;
      if (
        removed.some((label) => matches(label)) &&
        !remaining.some((label) => matches(label))
      ) {
        results.add(spec.path + ":" + String(action.line));
      }
    }
  }
  return [...results];
}
