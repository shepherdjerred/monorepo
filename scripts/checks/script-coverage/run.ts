/**
 * The root-scripts `test:coverage` run: Vitest over every test that
 * `uncovered-tests.txt` does not name, with this command's arguments passed
 * through. It fails before running anything when that list is wrong.
 */

import path from "node:path";

import { runAllowExit } from "../../lib/run.ts";
import { coveredTests, uncoveredListErrors } from "./lists.ts";
import { readUncoveredTests, selectableTests } from "./repository.ts";

const root = path.resolve(import.meta.dir, "../../..");
const uncovered = await readUncoveredTests(root);
const tests = await selectableTests(root);
const errors = uncoveredListErrors(uncovered, tests);
if (errors.length > 0) {
  for (const error of errors) console.error(error);
  process.exit(1);
}

// Vitest matches a filter as a substring of the path, so a relative one could
// also select another test; an absolute path names exactly one file.
const { exitCode } = await runAllowExit(
  [
    "bun",
    "--no-install",
    "--bun",
    "vitest",
    "--config",
    "../vitest.config.ts",
    "run",
    ...coveredTests(uncovered, tests).map((file) => path.join(root, file)),
    "--coverage",
    ...process.argv.slice(2),
  ],
  { cwd: path.join(root, "scripts") },
);
process.exit(exitCode);
