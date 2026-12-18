/**
 * Requirement traceability between `docs/model.md` and `src/`.
 *
 * The model document defines requirement IDs (`- D7. ...` for invariants and
 * preconditions, `| G1 | ...` rows for guarantees and decisions). Source cites
 * an ID in parentheses, `(D7)`, `(model D7)` or `(model C3, E1)`, and a test
 * proves one by naming it in its title. `docs/model-trace.json` holds only the
 * gaps: infrastructure directories that cite nothing yet (`pending`) or need
 * nothing by design (`exempt`), and invariants no test is titled with
 * (`untested`). The check fails both ways: a gap the file does not list fails,
 * and a listed gap that has been closed fails until its entry is removed.
 */

import ts from "typescript";
import { z } from "zod";

const ID = String.raw`[A-Z]{1,2}\d{1,2}`;
const DEFINITION_PATTERNS: readonly RegExp[] = [
  new RegExp(String.raw`^- (${ID})\. `, "u"),
  new RegExp(String.raw`^\| (${ID})\s+\|`, "u"),
];
const CITATION_PATTERN = new RegExp(
  String.raw`\((model |see )?(${ID}(?:(?:, | and |/)${ID})*)\)`,
  "gu",
);
const ID_PATTERN = new RegExp(ID, "gu");
/** Guarantees, decisions and preconditions are not tested by title. */
const NON_INVARIANT_PREFIXES: ReadonlySet<string> = new Set(["G", "X", "PC"]);
const TEST_FILE_PATTERN = /\.(?:test|spec)\.tsx?$/u;
const TEST_FUNCTIONS: ReadonlySet<string> = new Set(["test", "it", "describe"]);
/** The unit holding files directly in `src/infrastructure/`. */
export const ROOT_UNIT = ".";
const UNIT_ROOT = "src/infrastructure/";
const MIN_EXEMPT_REASON = 20;

export const TraceFileSchema = z.strictObject({
  version: z.literal(1),
  definedIds: z.number().int().nonnegative(),
  pending: z.array(z.string()),
  exempt: z.record(z.string(), z.string()),
  untested: z.array(z.string()),
});
export type TraceFile = z.infer<typeof TraceFileSchema>;

/** A `.ts` or `.tsx` file under `src/`, its path relative to the package. */
export type TracedFile = {
  readonly path: string;
  readonly text: string;
};

export type TraceSummary = {
  readonly definedIds: number;
  readonly citedInSource: number;
  readonly units: number;
  readonly uncitedUnits: readonly string[];
  readonly invariants: number;
  readonly untested: readonly string[];
};

export type TraceResult = {
  readonly problems: readonly string[];
  readonly summary: TraceSummary;
};

/** Requirement IDs in document order, and any defined more than once. */
export function parseDefinitions(modelText: string): {
  ids: string[];
  duplicates: string[];
} {
  const ids: string[] = [];
  const duplicates: string[] = [];
  for (const line of modelText.split("\n")) {
    for (const pattern of DEFINITION_PATTERNS) {
      const id = pattern.exec(line)?.[1];
      if (id === undefined) continue;
      if (ids.includes(id)) duplicates.push(id);
      else ids.push(id);
    }
  }
  return { ids, duplicates };
}

export function isInvariant(id: string): boolean {
  const prefix = /^[A-Z]+/u.exec(id)?.[0] ?? "";
  return !NON_INVARIANT_PREFIXES.has(prefix);
}

export function isTestFile(path: string): boolean {
  return TEST_FILE_PATTERN.test(path);
}

/**
 * Defined IDs cited in `text`, and undefined IDs written with `model `. An
 * undefined bare token such as `(A9)` is ignored: it cannot be told apart from
 * other parenthesised text.
 */
export function findCitations(
  text: string,
  defined: ReadonlySet<string>,
): { cited: Set<string>; undefinedModelIds: string[] } {
  const cited = new Set<string>();
  const undefinedModelIds: string[] = [];
  for (const match of text.matchAll(CITATION_PATTERN)) {
    const explicit = match[1] === "model ";
    for (const [id] of (match[2] ?? "").matchAll(ID_PATTERN)) {
      if (defined.has(id)) cited.add(id);
      else if (explicit) undefinedModelIds.push(id);
    }
  }
  return { cited, undefinedModelIds };
}

function calleeRoot(expression: ts.Expression): string | undefined {
  if (ts.isIdentifier(expression)) return expression.text;
  if (
    ts.isPropertyAccessExpression(expression) ||
    ts.isCallExpression(expression)
  ) {
    return calleeRoot(expression.expression);
  }
  return undefined;
}

function literalText(node: ts.Expression | undefined): string | undefined {
  if (node === undefined) return undefined;
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) {
    return node.text;
  }
  if (ts.isTemplateExpression(node)) {
    return [
      node.head.text,
      ...node.templateSpans.map((span) => span.literal.text),
    ].join("");
  }
  return undefined;
}

/**
 * Titles of `test`, `it` and `describe` calls, including `.each`, `.skip` and
 * `.only` forms: the first argument when it is a string or template literal.
 */
export function testTitles(path: string, text: string): string[] {
  const kind = path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS;
  const source = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    false,
    kind,
  );
  const titles: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const root = calleeRoot(node.expression);
      const title = literalText(node.arguments[0]);
      if (
        title !== undefined &&
        root !== undefined &&
        TEST_FUNCTIONS.has(root)
      ) {
        titles.push(title);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return titles;
}

/** The infrastructure unit a file belongs to, if any. */
export function unitOf(path: string): string | undefined {
  if (!path.startsWith(UNIT_ROOT)) return undefined;
  const rest = path.slice(UNIT_ROOT.length);
  const separator = rest.indexOf("/");
  return separator === -1 ? ROOT_UNIT : rest.slice(0, separator);
}

type Scan = {
  readonly citedInSource: Set<string>;
  readonly testedIds: Set<string>;
  readonly units: Set<string>;
  readonly citingUnits: Set<string>;
  readonly undefinedModel: string[];
};

function scanFile(
  scan: Scan,
  file: TracedFile,
  defined: ReadonlySet<string>,
): void {
  const unit = unitOf(file.path);
  if (unit !== undefined) scan.units.add(unit);
  const { cited, undefinedModelIds } = findCitations(file.text, defined);
  for (const id of undefinedModelIds) {
    scan.undefinedModel.push(
      `T2 ${file.path} cites "(model ${id})", which docs/model.md does not define. Fix the ID or define the requirement.`,
    );
  }
  if (isTestFile(file.path)) {
    const titles = testTitles(file.path, file.text).join("\n");
    for (const id of findCitations(titles, defined).cited)
      scan.testedIds.add(id);
    return;
  }
  for (const id of cited) scan.citedInSource.add(id);
  if (unit !== undefined && cited.size > 0) scan.citingUnits.add(unit);
}

function scanFiles(
  files: readonly TracedFile[],
  defined: ReadonlySet<string>,
): Scan {
  const scan: Scan = {
    citedInSource: new Set(),
    testedIds: new Set(),
    units: new Set(),
    citingUnits: new Set(),
    undefinedModel: [],
  };
  for (const file of files) scanFile(scan, file, defined);
  return scan;
}

function duplicatesIn(values: readonly string[]): string[] {
  return values.filter((value, index) => values.indexOf(value) !== index);
}

function checkDefinitions(
  duplicates: readonly string[],
  count: number,
  trace: TraceFile,
): string[] {
  const problems = duplicates.map(
    (id) => `T1 docs/model.md defines ${id} more than once.`,
  );
  if (trace.definedIds !== count) {
    problems.push(
      `T1 docs/model-trace.json "definedIds" is ${String(trace.definedIds)}, but docs/model.md defines ${String(count)} IDs. Update "definedIds" in the change that adds or removes a requirement.`,
    );
  }
  return problems;
}

function checkListShape(trace: TraceFile): string[] {
  const problems = duplicatesIn(trace.pending).map(
    (entry) =>
      `T4 docs/model-trace.json lists "${entry}" in "pending" more than once.`,
  );
  for (const [unit, reason] of Object.entries(trace.exempt)) {
    if (reason.trim().length < MIN_EXEMPT_REASON) {
      problems.push(
        `T4 docs/model-trace.json "exempt" reason for "${unit}" must say in at least ${String(MIN_EXEMPT_REASON)} characters why it implements no model rule.`,
      );
    }
    if (trace.pending.includes(unit)) {
      problems.push(
        `T4 docs/model-trace.json lists "${unit}" in both "pending" and "exempt"; keep one.`,
      );
    }
  }
  return problems;
}

function checkUncitedUnits(scan: Scan, trace: TraceFile): string[] {
  const listed = new Set([...trace.pending, ...Object.keys(trace.exempt)]);
  return [...scan.units]
    .toSorted()
    .filter((unit) => !listed.has(unit) && !scan.citingUnits.has(unit))
    .map(
      (unit) =>
        `T3 ${UNIT_ROOT}${unit} cites no requirement from docs/model.md. Cite the ID it implements in a comment, for example "(D7)", or add "${unit}" to "exempt" in docs/model-trace.json with the reason it needs none.`,
    );
}

function checkStaleUnits(scan: Scan, trace: TraceFile): string[] {
  const problems: string[] = [];
  for (const [list, entries] of [
    ["pending", trace.pending],
    ["exempt", Object.keys(trace.exempt)],
  ] as const) {
    for (const unit of new Set(entries)) {
      if (!scan.units.has(unit)) {
        problems.push(
          `T4 docs/model-trace.json "${list}" names "${unit}", which is not a directory under ${UNIT_ROOT}. Delete the entry.`,
        );
      } else if (scan.citingUnits.has(unit)) {
        problems.push(
          `T4 ${UNIT_ROOT}${unit} now cites a requirement. Delete "${unit}" from "${list}" in docs/model-trace.json.`,
        );
      }
    }
  }
  return problems;
}

function checkTests(
  ids: readonly string[],
  scan: Scan,
  trace: TraceFile,
): string[] {
  const problems: string[] = [];
  const invariants = ids.filter((id) => isInvariant(id));
  for (const entry of duplicatesIn(trace.untested)) {
    problems.push(
      `T6 docs/model-trace.json lists "${entry}" in "untested" more than once.`,
    );
  }
  for (const id of invariants) {
    if (!scan.testedIds.has(id) && !trace.untested.includes(id)) {
      problems.push(
        `T6 invariant ${id} has no test titled with it. Name the test that proves it, for example test("... (${id})"), or add "${id}" to "untested" in docs/model-trace.json.`,
      );
    }
  }
  for (const entry of new Set(trace.untested)) {
    if (!invariants.includes(entry)) {
      problems.push(
        `T6 docs/model-trace.json "untested" names "${entry}", which is not an invariant ID in docs/model.md. Delete the entry.`,
      );
    } else if (scan.testedIds.has(entry)) {
      problems.push(
        `T6 invariant ${entry} now has a test titled with it. Delete "${entry}" from "untested" in docs/model-trace.json.`,
      );
    }
  }
  return problems;
}

export function checkTrace(input: {
  readonly modelText: string;
  readonly trace: TraceFile;
  readonly files: readonly TracedFile[];
}): TraceResult {
  const { ids, duplicates } = parseDefinitions(input.modelText);
  const scan = scanFiles(input.files, new Set(ids));
  const problems = [
    ...checkDefinitions(duplicates, ids.length, input.trace),
    ...scan.undefinedModel,
    ...checkListShape(input.trace),
    ...checkUncitedUnits(scan, input.trace),
    ...checkStaleUnits(scan, input.trace),
    ...checkTests(ids, scan, input.trace),
  ];
  const invariants = ids.filter((id) => isInvariant(id));
  return {
    problems,
    summary: {
      definedIds: ids.length,
      citedInSource: scan.citedInSource.size,
      units: scan.units.size,
      uncitedUnits: [...scan.units]
        .filter((unit) => !scan.citingUnits.has(unit))
        .toSorted(),
      invariants: invariants.length,
      untested: invariants.filter((id) => !scan.testedIds.has(id)),
    },
  };
}
