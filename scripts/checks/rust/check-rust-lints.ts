/**
 * Fails when a Rust lint root does not carry the repository's lint table.
 *
 * Cargo shares lint levels only inside one workspace, and the repository has
 * six, so each lint root's `[lints]` (a single package) or `[workspace.lints]`
 * (a workspace) is a copy of `canonical-lints.toml`, plus the per-tree deltas
 * declared in that file. A lint root is a tracked Cargo.toml outside `sandbox/`
 * that declares a lint table or belongs to a package whose `lint` script runs
 * `cargo clippy`. The check also requires that:
 *
 *   - every member crate of a workspace root opts in with `[lints] workspace = true`;
 *   - the only `clippy.toml` outside `sandbox/` is the one at the repository root;
 *   - no `lint` script that runs clippy lowers a level (`-A`, `--cap-lints`,
 *     `RUSTFLAGS`) or drops `-D warnings`.
 *
 * Fix drift by editing the manifest to match `canonical-lints.toml` (or the
 * canonical file, for every tree at once).
 *
 *   bun run check-rust-lints
 */

import path from "node:path";
import { z } from "zod";

import { run } from "../../lib/run.ts";

const ROOT = path.resolve(import.meta.dir, "..", "..", "..");
const TABLES = ["rust", "cargo", "clippy"] as const;

const LintValueSchema = z.union([
  z.string(),
  z.object({ level: z.string(), priority: z.number().optional() }).strict(),
]);
const LintTablesSchema = z
  .object({
    rust: z.record(z.string(), LintValueSchema).optional(),
    cargo: z.record(z.string(), LintValueSchema).optional(),
    clippy: z.record(z.string(), LintValueSchema).optional(),
  })
  .strict();
const CanonicalSchema = z
  .object({
    lints: LintTablesSchema,
    delta: z
      .record(z.string(), z.object({ lints: LintTablesSchema }).strict())
      .default({}),
  })
  .strict();

export type Canonical = z.infer<typeof CanonicalSchema>;
type LintTables = z.infer<typeof LintTablesSchema>;

export function parseCanonical(text: string): Canonical {
  return CanonicalSchema.parse(Bun.TOML.parse(text));
}

/** The table a lint root at `tree` must carry: canonical with its delta over it. */
export function expectedTables(canonical: Canonical, tree: string): LintTables {
  const delta = canonical.delta[tree]?.lints;
  return Object.fromEntries(
    TABLES.map((table) => [
      table,
      { ...canonical.lints[table], ...delta?.[table] },
    ]),
  );
}

const ManifestSchema = z.looseObject({
  package: z.unknown().optional(),
  workspace: z.looseObject({ lints: z.unknown().optional() }).optional(),
  lints: z.record(z.string(), z.unknown()).optional(),
});

export type Manifest = z.infer<typeof ManifestSchema>;

/** The lint table a manifest declares, `member` for `[lints] workspace = true`, else none. */
export function declaredLints(
  manifest: Manifest,
): { kind: "table"; tables: unknown } | { kind: "member" } | undefined {
  if (manifest.workspace?.lints !== undefined) {
    return { kind: "table", tables: manifest.workspace.lints };
  }
  const lints = manifest.lints;
  if (lints === undefined) return undefined;
  if (lints["workspace"] === true) return { kind: "member" };
  return { kind: "table", tables: lints };
}

function describe(value: unknown): string {
  return typeof value === "string" ? value : JSON.stringify(value);
}

/** One line per difference between the expected and the declared tables. */
export function diffTables(expected: LintTables, declared: unknown): string[] {
  const parsed = LintTablesSchema.safeParse(declared);
  if (!parsed.success) {
    return [`lint tables are malformed: ${parsed.error.message}`];
  }
  const problems: string[] = [];
  for (const table of TABLES) {
    const want = expected[table] ?? {};
    const have = parsed.data[table] ?? {};
    for (const lint of new Set([...Object.keys(want), ...Object.keys(have)])) {
      const wanted = want[lint];
      const found = have[lint];
      if (JSON.stringify(wanted) === JSON.stringify(found)) continue;
      problems.push(
        wanted === undefined
          ? `${table}.${lint} = ${describe(found)} is not in the canonical table`
          : found === undefined
            ? `${table}.${lint} is missing (canonical: ${describe(wanted)})`
            : `${table}.${lint} = ${describe(found)} differs from canonical ${describe(wanted)}`,
      );
    }
  }
  return problems;
}

/** Problems with a package's `lint` script that runs clippy. */
export function lintScriptProblems(script: string): string[] {
  if (!/\bcargo clippy\b/u.test(script)) return [];
  const problems: string[] = [];
  if (!/-D warnings\b/u.test(script)) {
    problems.push("lint script runs clippy without `-D warnings`");
  }
  if (/(?:^|\s)-A\s|--cap-lints|RUSTFLAGS/u.test(script)) {
    problems.push(
      "lint script lowers a lint level (-A, --cap-lints or RUSTFLAGS)",
    );
  }
  return problems;
}

export type RepoInputs = {
  readonly canonical: Canonical;
  /** Tracked Cargo.toml paths outside `sandbox/`, with their parsed text. */
  readonly manifests: ReadonlyMap<string, Manifest>;
  /** `scripts.lint` of each tracked package.json, by package directory. */
  readonly lintScripts: ReadonlyMap<string, string>;
  /** Tracked `clippy.toml` paths outside `sandbox/`. */
  readonly clippyConfigs: readonly string[];
};

function dirOf(file: string): string {
  const dir = path.posix.dirname(file);
  return dir === "." ? "" : dir;
}

function isInside(dir: string, parent: string): boolean {
  return parent === "" || dir === parent || dir.startsWith(`${parent}/`);
}

type Manifests = RepoInputs["manifests"];

/** Packages whose `lint` script runs clippy, with that script's own problems. */
function clippyScriptProblems(lintScripts: RepoInputs["lintScripts"]): {
  packages: string[];
  problems: string[];
} {
  const packages = [...lintScripts]
    .filter(([, script]) => /\bcargo clippy\b/u.test(script))
    .map(([dir]) => dir);
  const problems = packages.flatMap((dir) =>
    lintScriptProblems(lintScripts.get(dir) ?? "").map(
      (problem) => `${dir}/package.json: ${problem}`,
    ),
  );
  return { packages, problems };
}

/** Lint roots: manifests that declare a table, and every clippy package. */
function lintRoots(
  manifests: Manifests,
  clippyPackages: string[],
): Set<string> {
  const roots = new Set<string>();
  for (const [file, manifest] of manifests) {
    if (declaredLints(manifest)?.kind === "table") roots.add(dirOf(file));
  }
  for (const dir of clippyPackages) {
    const direct = path.posix.join(dir, "Cargo.toml");
    if (manifests.has(direct)) {
      roots.add(dir);
      continue;
    }
    const nested = [...manifests]
      .filter(
        ([file, manifest]) =>
          isInside(dirOf(file), dir) &&
          declaredLints(manifest)?.kind !== "member",
      )
      .map(([file]) => dirOf(file));
    if (nested.length > 0) {
      for (const nestedDir of nested) roots.add(nestedDir);
    } else {
      roots.add(dir);
    }
  }
  return roots;
}

function rootProblems(
  canonical: Canonical,
  manifests: Manifests,
  roots: Set<string>,
): string[] {
  return [...roots].toSorted().flatMap((dir) => {
    const file = path.posix.join(dir, "Cargo.toml");
    const manifest = manifests.get(file);
    if (manifest === undefined) {
      return [`${dir}: lint script runs clippy but there is no Cargo.toml`];
    }
    const declared = declaredLints(manifest);
    if (declared?.kind !== "table") {
      return [`${file}: no [lints] or [workspace.lints] table`];
    }
    return diffTables(expectedTables(canonical, dir), declared.tables).map(
      (problem) => `${file}: ${problem}`,
    );
  });
}

function memberProblems(manifests: Manifests, roots: Set<string>): string[] {
  return [...manifests].flatMap(([file, manifest]) => {
    if (manifest.package === undefined) return [];
    const dir = dirOf(file);
    const owner = [...roots].find(
      (root) => root !== dir && isInside(dir, root),
    );
    const optedIn = declaredLints(manifest)?.kind === "member";
    return owner === undefined || optedIn
      ? []
      : [`${file}: member of ${owner} without \`[lints] workspace = true\``];
  });
}

function clippyConfigProblems(clippyConfigs: readonly string[]): string[] {
  const extra = clippyConfigs
    .filter((file) => file !== "clippy.toml")
    .map(
      (file) => `${file}: clippy thresholds live in the one root clippy.toml`,
    );
  return clippyConfigs.includes("clippy.toml")
    ? extra
    : [...extra, "clippy.toml: the root clippy.toml is missing"];
}

export function findProblems(inputs: RepoInputs): string[] {
  const { canonical, manifests, lintScripts, clippyConfigs } = inputs;
  const clippy = clippyScriptProblems(lintScripts);
  const roots = lintRoots(manifests, clippy.packages);
  const staleDeltas = Object.keys(canonical.delta)
    .filter((tree) => !roots.has(tree))
    .map(
      (tree) =>
        `canonical-lints.toml: delta for ${tree}, which is not a lint root`,
    );
  return [
    ...clippy.problems,
    ...rootProblems(canonical, manifests, roots),
    ...memberProblems(manifests, roots),
    ...staleDeltas,
    ...clippyConfigProblems(clippyConfigs),
  ];
}

async function tracked(...patterns: string[]): Promise<string[]> {
  const result = await run(["git", "ls-files", "-z", "--", ...patterns], {
    cwd: ROOT,
    capture: true,
    echoCapturedStdout: false,
  });
  return result.stdout
    .split("\0")
    .filter((file) => file !== "" && !file.startsWith("sandbox/"));
}

const PackageScriptsSchema = z.object({
  scripts: z.record(z.string(), z.string()).optional(),
});

export async function loadInputs(): Promise<RepoInputs> {
  const canonical = parseCanonical(
    await Bun.file(`${import.meta.dir}/canonical-lints.toml`).text(),
  );
  const manifests = new Map<string, Manifest>();
  for (const file of await tracked("Cargo.toml", "**/Cargo.toml")) {
    const text = await Bun.file(path.join(ROOT, file)).text();
    manifests.set(file, ManifestSchema.parse(Bun.TOML.parse(text)));
  }
  const lintScripts = new Map<string, string>();
  for (const file of await tracked("package.json", "**/package.json")) {
    const lint = PackageScriptsSchema.parse(
      await Bun.file(path.join(ROOT, file)).json(),
    ).scripts?.["lint"];
    if (lint !== undefined) lintScripts.set(dirOf(file), lint);
  }
  return {
    canonical,
    manifests,
    lintScripts,
    clippyConfigs: await tracked("clippy.toml", "**/clippy.toml"),
  };
}

/** Render the verdict: the lines to print and whether the check passed. */
export function report(inputs: RepoInputs): { ok: boolean; lines: string[] } {
  const problems = findProblems(inputs);
  if (problems.length > 0) {
    return {
      ok: false,
      lines: [
        ...problems.map((problem) => `FAIL ${problem}`),
        `\ncheck-rust-lints: FAIL (${String(problems.length)} problem(s)). Make each manifest's lint table match scripts/checks/rust/canonical-lints.toml.`,
      ],
    };
  }
  return {
    ok: true,
    lines: [
      `check-rust-lints: OK (${String(inputs.manifests.size)} manifests, lint tables match canonical-lints.toml)`,
    ],
  };
}

if (import.meta.main) {
  const { ok, lines } = report(await loadInputs());
  for (const line of lines) (ok ? console.log : console.error)(line);
  if (!ok) process.exit(1);
}
