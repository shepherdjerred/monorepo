/** Judge already selected changes using the same rules for local submit and CI. */

import { z } from "zod";
import {
  measureChange,
  type Change,
  type DeclarationFile,
  type Measured,
} from "./measure.ts";
import {
  CHECK_NAME,
  DECLARATIONS_DIR,
  LOCAL_CHECKS,
  parseDeclaration,
} from "./schema.ts";

/** A change that adds more source lines than this needs a declaration. */
export const LINE_THRESHOLD = 3000;
/** A change that creates more workspaces than this needs a declaration. */
export const WORKSPACE_THRESHOLD = 1;
/**
 * A kept declaration whose declaring commit is at least this many commits
 * behind `base` is stale (already merged) and must be deleted.
 */
export const STALE_DECLARATION_COMMITS = 5;

const FILE_NAME = /\/[a-z0-9]+(?:-[a-z0-9]+)*\.json$/u;
const WIKI =
  "packages/docs/wiki/src/content/docs/explanation/architecture-enforcement.md";

export function needsDeclaration(measured: Measured): boolean {
  return (
    measured.addedSourceLines > LINE_THRESHOLD ||
    measured.createdWorkspaces.length > WORKSPACE_THRESHOLD
  );
}

/** How far a declared count may be from the measured one. */
export function tolerance(measuredLines: number): number {
  return Math.max(100, Math.floor(measuredLines / 10));
}

function describe(measured: Measured): string {
  const created = measured.createdWorkspaces;
  return `${String(measured.addedSourceLines)} added source lines, ${String(created.length)} created workspace(s)${created.length === 0 ? "" : ` (${created.join(", ")})`}`;
}

function missing(measured: Measured): string {
  const largest = measured.files
    .slice(0, 5)
    .map(({ path, added }) => `    ${String(added)}  ${path}`);
  return `${describe(measured)}, and no new declaration (limits without one: ${String(LINE_THRESHOLD)} lines, ${String(WORKSPACE_THRESHOLD)} workspace).
  Split the change, or say why it is one change and show it was checked:
    1. Run ${LOCAL_CHECKS.join(", ")}. This check is the one failure to expect.
    2. Add ${DECLARATIONS_DIR}/<branch-name>.json in this change and delete any other file there.
  Format: ${WIKI}
  Largest files:
${largest.join("\n")}`;
}

const text = (value: string): string => value.trim().replaceAll(/\s+/gu, " ");

/** Whether an earlier declaration gave the same reason, word for word. */
function repeats(
  whyNotSplit: string,
  earlier: readonly DeclarationFile[],
): boolean {
  const Reason = z.object({ whyNotSplit: z.string() });
  return earlier.some(
    (file) =>
      text(Reason.parse(JSON.parse(file.text)).whyNotSplit) ===
      text(whyNotSplit),
  );
}

function declarationViolations(
  file: DeclarationFile,
  measured: Measured,
): string[] {
  const parsed = parseDeclaration(file.text);
  if ("problem" in parsed) return [`${file.path}: ${parsed.problem}`];
  const { addedSourceLines, createdWorkspaces, whyNotSplit } =
    parsed.declaration;
  const violations: string[] = [];
  if (!FILE_NAME.test(file.path))
    violations.push(`${file.path}: name the file in lower-case-with-hyphens.`);
  if (
    Math.abs(addedSourceLines - measured.addedSourceLines) >
    tolerance(measured.addedSourceLines)
  )
    violations.push(
      `${file.path}: addedSourceLines is ${String(addedSourceLines)}, but this change adds ${String(measured.addedSourceLines)}. Update the number, and the check results if the code changed since.`,
    );
  if (
    createdWorkspaces.toSorted().join("\n") !==
    measured.createdWorkspaces.join("\n")
  )
    violations.push(
      `${file.path}: createdWorkspaces is [${createdWorkspaces.join(", ")}], but this change creates [${measured.createdWorkspaces.join(", ")}].`,
    );
  if (repeats(whyNotSplit, measured.declarationsAtBase))
    violations.push(
      `${file.path}: whyNotSplit is copied from an earlier declaration. Say why this change cannot be split.`,
    );
  return violations;
}

/**
 * Every broken rule. Only a declaration file this change adds covers it: one
 * that its parent already has was written for another change.
 */
function evaluate(measured: Measured, checkStale: boolean): string[] {
  const atBase = new Set(measured.declarationsAtBase.map(({ path }) => path));
  const added = measured.declarationsAtHead.filter(
    ({ path }) => !atBase.has(path),
  );
  const [declaration, ...extra] = added;
  if (declaration === undefined) {
    const stale = checkStale
      ? measured.keptDeclarationAges
          .filter(
            ({ commitsBehindBase }) =>
              commitsBehindBase >= STALE_DECLARATION_COMMITS,
          )
          .map(
            ({ path, commitsBehindBase }) =>
              `Delete ${path}: its declaring change already merged (${String(commitsBehindBase)} commits ago on base), and Git history keeps it.`,
          )
      : [];
    return needsDeclaration(measured) ? [missing(measured), ...stale] : stale;
  }
  if (extra.length > 0)
    return [
      `This change adds ${String(added.length)} declarations (${added.map(({ path }) => path).join(", ")}). Keep one.`,
    ];
  return [
    ...declarationViolations(declaration, measured),
    ...measured.keptDeclarations.map(
      (path) =>
        `Delete ${path} in this change: it covers an earlier one, and Git history keeps it.`,
    ),
  ];
}

export async function judgeChanges(
  repoRoot: string,
  changes: readonly Change[],
  { json, log }: { json: boolean; log: (line: string) => void },
): Promise<number> {
  let failed = 0;
  for (const [index, change] of changes.entries()) {
    const measured = await measureChange(repoRoot, change);
    if (json) {
      const { files, addedSourceLines, createdWorkspaces } = measured;
      const { label } = change;
      const summary = { label, addedSourceLines, createdWorkspaces, files };
      log(JSON.stringify(summary, null, 2));
      continue;
    }
    const violations = evaluate(measured, index === changes.length - 1);
    if (violations.length === 0) {
      log(`${CHECK_NAME}: ${change.label}: ${describe(measured)}: ok`);
      continue;
    }
    failed += 1;
    for (const violation of violations)
      log(`${CHECK_NAME}: ${change.label}: ${violation}\n`);
  }
  return failed === 0 ? 0 : 1;
}
