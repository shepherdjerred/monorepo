import path from "node:path";
import { listEntries, readBlobs } from "../../lib/gates/git.ts";
import { ownerOf, ROOT_PACKAGE } from "./workspaces.ts";

type Reads = ReadonlyMap<string, ReadonlySet<string>>;

/** Compare committed blobs, including when the assembled train is not HEAD.
 * Broad changes and unusual paths still get the full audit after Verify. */
export async function newTestReads(
  files: readonly string[],
  directories: () => readonly string[] | Promise<readonly string[]>,
  { tree, base, head }: { tree: string; base: string; head: string },
): Promise<Reads> {
  const added = new Map<string, Set<string>>();
  const tests = files.filter((file) =>
    /^packages\/[\w./-]+\.(?:test|spec)\.[cm]?[jt]sx?$/u.test(file),
  );
  if (tests.length === 0 || tests.length > 96) return added;
  const listed = await listEntries(tree, head, tests);
  const current = listed.filter((e) => tests.includes(e.path));
  if (current.length === 0) return added;
  const previous = await listEntries(
    tree,
    base,
    current.map((e) => e.path),
  );
  const all = [...previous, ...current];
  if (
    all.length > 192 ||
    all.reduce((size, e) => size + e.bytes, 0) > 3 * 1024 * 1024
  )
    return added;
  const text = await readBlobs(tree, all);
  const { scanSource } = await import("./source-graph.ts");
  const roots = await directories();
  const workspaces = roots.map((directory) => ({
    directory,
    name: directory,
  }));
  function targets(file: string, source: string) {
    const scan = scanSource(file, source);
    return new Set([
      ...scan.named,
      ...scan.relativeReads.map((read) =>
        path.posix.join(path.posix.dirname(file), read),
      ),
    ]);
  }
  for (const entry of current) {
    const file = entry.path;
    const owner = ownerOf(workspaces, file);
    if (owner === ROOT_PACKAGE) continue;
    const before = previous.find((e) => e.path === file);
    const prior =
      before === undefined ? new Set<string>() : targets(file, text(before));
    const reads = targets(file, text(entry));
    for (const target of reads) {
      if (
        !target.startsWith("packages/") ||
        prior.has(target) ||
        ownerOf(workspaces, target) === owner
      )
        reads.delete(target);
    }
    if (reads.size > 0) added.set(file, reads);
  }
  return added;
}
