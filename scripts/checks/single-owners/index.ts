#!/usr/bin/env bun

/**
 * Some concepts have one owner across the repository. A copy that is not in
 * `config/single-owners.json` fails, and so does an entry whose copy is gone.
 *
 *   bun run check-single-owners          # check every tracked source file
 *   bun run check-single-owners --json   # print every occurrence
 *   bun run check-single-owners --write  # lower counts and drop finished entries
 */

import path from "node:path";

import { trackedExistingFiles } from "../../lib/tracked-files.ts";
import { resolveChangeBase, textAt } from "../../tools/change-scope.ts";
import {
  evaluate,
  findOccurrences,
  formatList,
  isScanned,
  LIST_FILE,
  parseList,
  shrinkList,
} from "./evaluate.ts";
import { RULES } from "./rules.ts";

const root = path.resolve(import.meta.dir, "../../..");
process.chdir(root);

const tracked = await trackedExistingFiles();
const paths = tracked.filter((file) => isScanned(file));
if (paths.length === 0) throw new Error("No tracked source files to check");
const perFile = await Promise.all(
  paths.map(async (file) =>
    findOccurrences(RULES, { path: file, text: await Bun.file(file).text() }),
  ),
);
const found = perFile.flat();

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(found, null, 2));
  process.exit(0);
}

const listFile = Bun.file(LIST_FILE);
if (process.argv.includes("--write")) {
  await listFile.write(
    formatList(shrinkList(parseList(await listFile.text()), found)),
  );
}

const allow = parseList(await listFile.text());
const base = await resolveChangeBase("check-single-owners", root, Bun.env);
const baseText = await textAt(root, base, LIST_FILE);
const violations = evaluate({
  rules: RULES,
  found,
  allow,
  base: baseText === undefined ? undefined : parseList(baseText),
});
if (violations.length > 0) {
  console.error(
    `check-single-owners: ${String(violations.length)} violation(s)\n`,
  );
  for (const violation of violations) console.error(`  ${violation}\n`);
  process.exit(1);
}
console.log(
  `${String(paths.length)} files checked; copies still listed: ${RULES.map(
    ({ id }) =>
      `${id} in ${String(allow.filter(({ rule }) => rule === id).length)} files`,
  ).join(", ")}.`,
);
