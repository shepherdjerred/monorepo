import { type Entry, listEntries, readBlobs } from "./git.ts";

/** Advisory only. A matching label could still come from another module. */
async function changedActionTests(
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
  const { browserActions, copyLiterals } = await import("./action-copy.ts");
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

export async function browserNotes(
  tree: string,
  base: string,
  files: string[],
  browserOwners: { directory: string }[],
): Promise<string[]> {
  if (browserOwners.length > 2) return [];
  const notes: string[] = [];
  for (const { directory } of browserOwners) {
    const paths = files.filter(
      (p) =>
        p.startsWith(directory + "/src/") &&
        /^[\w./-]+\.tsx?$/u.test(p) &&
        !/\.(?:spec|test|d)\.tsx?$/u.test(p),
    );
    if (paths.length === 0 || paths.length > 64) continue;
    try {
      const matches = await changedActionTests(tree, {
        base,
        paths,
        directory,
      });
      if (matches.length > 0) {
        notes.push(
          `gates: ${String(matches.length)} Playwright ${matches.length === 1 ? "test uses" : "tests use"} text removed from edited sources. Review these actions before landing (advisory only).\n  ${matches.slice(0, 10).join("\n  ")}`,
        );
      }
    } catch {
      notes.push(
        "gates: could not inspect browser actions. Check affected Playwright tests before landing.",
      );
    }
  }

  return notes;
}
