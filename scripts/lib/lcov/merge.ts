/**
 * Merges the per-step coverage reports of one workspace into one figure. Each
 * `ci` tier step (a shard or group) runs in its own Vitest process and sees
 * only part of the suite, so a workspace's coverage is the union of its steps.
 * It reads LCOV (Vitest), Go cover profiles and Cobertura (.NET).
 */
import path from "node:path";
import { XMLParser } from "fast-xml-parser";
import { z } from "zod";

type FileCoverage = {
  /** Line number to hits; a Go profile counts statements instead. */
  readonly lines: Map<string, number>;
  readonly functions: Map<string, number>;
};

/** Source file (relative to the workspace root, `/`-separated) to hits. */
export type MergedCoverage = Map<string, FileCoverage>;

type CoverageMetric = {
  readonly covered: number;
  readonly total: number;
};

type CoverageTotals = {
  readonly lines: CoverageMetric;
  readonly functions: CoverageMetric;
};

function fileCoverage(merged: MergedCoverage, file: string): FileCoverage {
  const existing = merged.get(file);
  if (existing !== undefined) return existing;
  const created: FileCoverage = { lines: new Map(), functions: new Map() };
  merged.set(file, created);
  return created;
}

function sourcePath(value: string, workspaceRoot: string): string {
  const relative = path.isAbsolute(value)
    ? path.relative(workspaceRoot, value)
    : value;
  return relative.split(path.sep).join("/");
}

function parseCount(value: string, record: string): number {
  const count = Number(value);
  if (!Number.isSafeInteger(count) || count < 0) {
    throw new Error(`Malformed coverage record: ${record}`);
  }
  return count;
}

function addHits(metric: Map<string, number>, key: string, hits: number): void {
  metric.set(key, (metric.get(key) ?? 0) + hits);
}

function functionKey(name: string, seen: Map<string, number>): string {
  const occurrence = seen.get(name) ?? 0;
  seen.set(name, occurrence + 1);
  return `${name}#${String(occurrence)}`;
}

/**
 * Adds one LCOV report to `merged`, summing hits per line and per function.
 * Functions are keyed by name and occurrence order, because `FNDA` records
 * name a function only by its `FN` name and a file may declare two functions
 * with the same name.
 */
export function addLcovReport(
  merged: MergedCoverage,
  report: string,
  workspaceRoot: string,
): void {
  let current: FileCoverage | undefined;
  let declared = new Map<string, number>();
  let executed = new Map<string, number>();
  for (const rawLine of report.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line.startsWith("SF:")) {
      current = fileCoverage(merged, sourcePath(line.slice(3), workspaceRoot));
      declared = new Map();
      executed = new Map();
    } else if (line === "end_of_record") {
      current = undefined;
    } else if (current === undefined) {
      continue;
    } else if (line.startsWith("DA:")) {
      const [lineNumber, hits] = line.slice(3).split(",");
      if (lineNumber === undefined || hits === undefined) {
        throw new Error(`Malformed coverage record: ${line}`);
      }
      addHits(
        current.lines,
        String(parseCount(lineNumber, line)),
        parseCount(hits, line),
      );
    } else if (line.startsWith("FN:")) {
      const key = functionKey(line.slice(line.indexOf(",") + 1), declared);
      addHits(current.functions, key, 0);
    } else if (line.startsWith("FNDA:")) {
      const separator = line.indexOf(",");
      const hits = parseCount(line.slice(5, separator), line);
      const key = functionKey(line.slice(separator + 1), executed);
      addHits(current.functions, key, hits);
    }
  }
}

const BLOCK = /^(.+):(\d+\.\d+,\d+\.\d+) (\d+) (\d+)$/u;

function goModulePath(goMod: string): string {
  const declared = /^module\s+(\S+)/mu.exec(goMod)?.[1];
  if (declared === undefined) throw new Error("go.mod declares no module");
  return declared.replaceAll('"', "");
}

/**
 * Adds one `go test -coverprofile` report. A profile counts statements, not
 * lines, and has no function records; each statement of a block is one entry
 * in `lines`, so the merged percentage is the one `go tool cover` prints.
 * `goMod` is the workspace's `go.mod`; its module path prefixes every file.
 */
export function addGoProfile(
  merged: MergedCoverage,
  profile: string,
  goMod: string,
): void {
  const modulePath = goModulePath(goMod);
  for (const rawLine of profile.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (line === "" || line.startsWith("mode:")) continue;
    const [, file, block, statements, hits] = BLOCK.exec(line) ?? [];
    if (
      file === undefined ||
      block === undefined ||
      statements === undefined ||
      hits === undefined
    ) {
      throw new Error(`Malformed coverage record: ${line}`);
    }
    if (!file.startsWith(`${modulePath}/`)) {
      throw new Error(`${file} is outside the Go module ${modulePath}`);
    }
    const { lines } = fileCoverage(merged, file.slice(modulePath.length + 1));
    for (let index = 0; index < Number(statements); index++) {
      addHits(lines, `${block}#${String(index)}`, Number(hits));
    }
  }
}

const REPEATED_ELEMENTS = new Set(["package", "class", "method", "line"]);

const coberturaParser = new XMLParser({
  ignoreAttributes: false,
  isArray: (name) => REPEATED_ELEMENTS.has(name),
});

/** An element with no children parses as an empty string. */
function childList<Item extends z.ZodType>(name: string, item: Item) {
  return z
    .union([z.literal(""), z.record(z.string(), z.unknown())])
    .optional()
    .transform((parent) =>
      parent === undefined || parent === "" ? [] : (parent[name] ?? []),
    )
    .pipe(z.array(item));
}

const LineSchema = z.object({ "@_number": z.string(), "@_hits": z.string() });
const MethodSchema = z.object({
  "@_name": z.string(),
  "@_signature": z.string(),
  lines: childList("line", LineSchema),
});
const ClassSchema = z.object({
  "@_name": z.string(),
  "@_filename": z.string().min(1),
  methods: childList("method", MethodSchema),
  lines: childList("line", LineSchema),
});
const CoberturaSchema = z.object({
  coverage: z.object({
    packages: childList(
      "package",
      z.object({ classes: childList("class", ClassSchema) }),
    ),
  }),
});

/**
 * Adds one Cobertura report (`dotnet test --coverage`). A class repeats its
 * methods' lines, so lines come from the class and methods only say which
 * functions ran.
 */
export function addCoberturaReport(
  merged: MergedCoverage,
  report: string,
  workspaceRoot: string,
): void {
  const { coverage } = CoberturaSchema.parse(coberturaParser.parse(report));
  for (const type of coverage.packages.flatMap(({ classes }) => classes)) {
    const file = fileCoverage(
      merged,
      sourcePath(type["@_filename"], workspaceRoot),
    );
    for (const line of type.lines) {
      const record = `${type["@_filename"]}:${line["@_number"]}`;
      addHits(file.lines, line["@_number"], parseCount(line["@_hits"], record));
    }
    for (const method of type.methods) {
      const name = `${type["@_name"]}.${method["@_name"]}${method["@_signature"]}`;
      const ran = method.lines.some((line) => line["@_hits"] !== "0");
      addHits(file.functions, name, ran ? 1 : 0);
    }
  }
}

/**
 * Keeps only the workspace's own files: drops files outside its directory
 * and files of nested workspaces, which their own workspace measures.
 */
export function ownFiles(
  merged: MergedCoverage,
  nestedWorkspaces: readonly string[],
): MergedCoverage {
  const owned: MergedCoverage = new Map();
  for (const [file, coverage] of merged) {
    const foreign =
      file.startsWith("../") ||
      path.isAbsolute(file) ||
      nestedWorkspaces.some((nested) => file.startsWith(`${nested}/`));
    if (!foreign) owned.set(file, coverage);
  }
  return owned;
}

export function summarizeCoverage(merged: MergedCoverage): CoverageTotals {
  let linesCovered = 0;
  let linesTotal = 0;
  let functionsCovered = 0;
  let functionsTotal = 0;
  for (const file of merged.values()) {
    for (const hits of file.lines.values()) {
      linesTotal += 1;
      if (hits > 0) linesCovered += 1;
    }
    for (const hits of file.functions.values()) {
      functionsTotal += 1;
      if (hits > 0) functionsCovered += 1;
    }
  }
  return {
    lines: { covered: linesCovered, total: linesTotal },
    functions: { covered: functionsCovered, total: functionsTotal },
  };
}

/** Istanbul's percentage: 100 when nothing is measurable. */
export function coveragePercent(metric: CoverageMetric): number {
  return metric.total === 0 ? 100 : (metric.covered / metric.total) * 100;
}
