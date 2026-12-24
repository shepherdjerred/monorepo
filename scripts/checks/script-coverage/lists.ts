/**
 * The tests the root-scripts `test:coverage` run leaves out.
 *
 * Coverage counts only the files the tests load, so running every root test
 * pulls in sources that sit far below the 90% gate. `uncovered-tests.txt` names
 * the tests left out for that or another reason; every other test Vitest can
 * select in `scripts/` runs, so a new one is covered without an edit. The list
 * shrinks freely. An entry the change base did not have fails unless its reason
 * names a Tracker issue, and moving a test file keeps its entry.
 */

export const UNCOVERED_FILE =
  "scripts/checks/script-coverage/uncovered-tests.txt";

const MINIMUM_REASON_LENGTH = 20;
const TRACKER_ISSUE = /\bAI-\d+\b/u;

export type UncoveredTest = { readonly file: string; readonly reason: string };

export function parseUncoveredTests(text: string): UncoveredTest[] {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith("#"))
    .map((line) => {
      const [file = "", ...reason] = line.split(":");
      return { file: file.trim(), reason: reason.join(":").trim() };
    });
}

/** What is wrong with the list, given every test Vitest can select. */
export function uncoveredListErrors(
  uncovered: readonly UncoveredTest[],
  tests: readonly string[],
): string[] {
  const known = new Set(tests);
  return uncovered.flatMap(({ file, reason }, index) => {
    const previous = uncovered[index - 1]?.file;
    const problems: string[] = [];
    if (previous !== undefined && previous >= file)
      problems.push(
        "is out of order or repeated; keep one entry per line in code-unit order",
      );
    if (!known.has(file))
      problems.push(
        "is not a test the scripts Vitest config selects; remove or correct the line",
      );
    if (reason.length < MINIMUM_REASON_LENGTH)
      problems.push(
        `has no reason of at least ${String(MINIMUM_REASON_LENGTH)} characters; write it as "<path>: <reason>"`,
      );
    return problems.map((problem) => `${UNCOVERED_FILE}: ${file} ${problem}`);
  });
}

/** The tests the coverage run selects: all that the list does not name. */
export function coveredTests(
  uncovered: readonly UncoveredTest[],
  tests: readonly string[],
): string[] {
  const left = new Set(uncovered.map(({ file }) => file));
  return tests.filter((file) => !left.has(file));
}

/**
 * Entries the change base did not have and whose reason names no Tracker
 * issue. `renames` maps a moved file's new path to its old one.
 */
export function uncoveredGrowthErrors(
  uncovered: readonly UncoveredTest[],
  base: readonly UncoveredTest[],
  renames: ReadonlyMap<string, string>,
): string[] {
  const atBase = new Set(base.map(({ file }) => file));
  return uncovered
    .filter(
      ({ file, reason }) =>
        !atBase.has(renames.get(file) ?? file) && !TRACKER_ISSUE.test(reason),
    )
    .map(
      ({ file }) =>
        `${UNCOVERED_FILE}: ${file} is new since the change base; remove the line so the test runs under the 90% gate, or name the Tracker issue (AI-<n>) that will cover it in the reason`,
    );
}
