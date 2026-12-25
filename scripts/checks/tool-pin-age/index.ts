#!/usr/bin/env bun

/**
 * Every tool pinned in `.mise.toml` was at least 30 days old when it was
 * adopted, or is recorded as a targeted update.
 *
 *   bun run check-tool-pin-age           # offline check
 *   bun run check-tool-pin-age --update  # look up and record changed pins
 *   bun run check-tool-pin-age --update --targeted jq  # jq may be any age
 */

import path from "node:path";
import { parseArgs } from "node:util";

import { run } from "../../lib/run.ts";
import { resolveChangeBase, textAt } from "../../tools/change-scope.ts";
import {
  ageViolations,
  parsePins,
  parseRecords,
  PINS_FILE,
  RECORDS_FILE,
  startingListGrowth,
} from "./judge.ts";
import { releaseFrom, updateRecords, type Release } from "./update.ts";

const { values: options } = parseArgs({
  options: {
    update: { type: "boolean", default: false },
    targeted: { type: "string", multiple: true, default: [] },
  },
});
if (options.targeted.length > 0 && !options.update) {
  throw new Error("--targeted records a pin, so it needs --update");
}

const root = path.resolve(import.meta.dir, "../../..");
const recordsFile = Bun.file(path.join(root, RECORDS_FILE));

async function lookup(
  tool: string,
  version: string,
): Promise<Release | undefined> {
  const { stdout } = await run(["mise", "ls-remote", tool, "--json"], {
    cwd: root,
    capture: true,
    echoCapturedStdout: false,
  });
  return releaseFrom(stdout, tool, version);
}

const pins = parsePins(
  Bun.TOML.parse(await Bun.file(path.join(root, PINS_FILE)).text()),
);
const recorded = parseRecords(await recordsFile.text());

if (options.update) {
  const { records, unknown } = await updateRecords(
    pins,
    recorded,
    { now: new Date(), targeted: new Set(options.targeted) },
    lookup,
  );
  await recordsFile.write(`${JSON.stringify({ tools: records }, null, 2)}\n`);
  for (const pin of unknown) {
    console.error(
      `${pin}: upstream metadata has no release date; record it in ${RECORDS_FILE} by hand, with the release page as its source`,
    );
  }
}

const records = parseRecords(await recordsFile.text());
const base = await resolveChangeBase("check-tool-pin-age", root, Bun.env);
const baseText = await textAt(root, base, RECORDS_FILE);
const violations = [
  ...ageViolations(pins, records, new Date()),
  ...startingListGrowth(
    records,
    baseText === undefined ? undefined : parseRecords(baseText),
  ),
];
if (violations.length > 0) {
  console.error(`Tool pins that break the 30-day rule (${RECORDS_FILE}):\n`);
  for (const violation of violations) console.error(`  ${violation}`);
  process.exit(1);
}
const young = Object.values(records).filter(
  ({ exception }) => exception !== undefined,
).length;
console.log(
  `${String(Object.keys(pins).length)} tool pins have a release date; ${String(young)} adopted early under a recorded exception.`,
);
