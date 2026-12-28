#!/usr/bin/env bun

/**
 * Every workspace over 3,000 source lines stays near its recorded size and
 * shape (`config/system-budgets.json`).
 *
 *   bun run check-system-budgets                       # check
 *   bun run check-system-budgets -- --json             # print every measurement
 *   bun run check-system-budgets -- --write [path...]  # record measured numbers
 *
 * `--write` with no path records only what fails. See the wiki page
 * "Why module boundaries are a lint gate".
 */

import { realpath } from "node:fs/promises";
import path from "node:path";
import { z } from "zod";
import { trackedExistingFiles } from "../../lib/tracked-files.ts";
import { resolveChangeBase, textAt } from "../../tools/change-scope.ts";
import {
  evaluate,
  judgesOneChange,
  writeRows,
  type Measurements,
} from "./evaluate.ts";
import { measureWorkspaces } from "./scan.ts";
import { BUDGETS_FILE, formatBudgets, parseBudgets } from "./schema.ts";

const repoRoot = await realpath(path.resolve(import.meta.dir, "../../.."));

async function measureAll(): Promise<Measurements> {
  const { workspaces } = z
    .object({ workspaces: z.array(z.string()) })
    .parse(await Bun.file(path.join(repoRoot, "package.json")).json());
  const tracked = new Set(await trackedExistingFiles());
  return measureWorkspaces({ repoRoot, workspaces, tracked });
}

process.chdir(repoRoot);
const args = process.argv.slice(2);
const flag = args[0];
if (flag !== undefined && flag !== "--json" && flag !== "--write")
  throw new Error(`unknown argument ${flag}; use --json or --write [path...]`);
const budgets = Bun.file(path.join(repoRoot, BUDGETS_FILE));
const measured = await measureAll();

if (flag === "--json") {
  console.log(
    JSON.stringify(
      {
        measured: Object.fromEntries(measured.numbers),
        unmeasured: Object.fromEntries(measured.unmeasured),
      },
      null,
      2,
    ),
  );
} else if (flag === "--write") {
  const rows = (await budgets.exists())
    ? parseBudgets(await budgets.text())
    : {};
  await budgets.write(formatBudgets(writeRows(rows, measured, args.slice(1))));
} else {
  const rows = parseBudgets(await budgets.text());
  const base = await resolveChangeBase(
    "check-system-budgets",
    repoRoot,
    Bun.env,
  );
  const baseText = await textAt(repoRoot, base, BUDGETS_FILE);
  const violations = evaluate(
    rows,
    measured,
    baseText === undefined
      ? undefined
      : { rows: parseBudgets(baseText), exact: judgesOneChange(Bun.env) },
  );
  if (violations.length > 0) {
    console.error(
      `check-system-budgets: ${String(violations.length)} violation(s)\n\n${violations.join("\n\n")}`,
    );
    process.exit(1);
  }
  console.log(
    `check-system-budgets: ${String(Object.keys(rows).length)} rows within budget; ${String(measured.numbers.size)} workspaces measured, ${String(measured.unmeasured.size)} without a measurable source root.`,
  );
}
