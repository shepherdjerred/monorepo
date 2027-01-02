#!/usr/bin/env bun

/**
 * `bun run jscpd`: exact duplication in every first-party language, held to a
 * committed baseline per language (`.jscpd-baseline*.json`). See `ratchet.ts`
 * for the rules and `languages.ts` for what is read.
 *
 * `--update` lowers the baselines to the current counts and writes nothing if
 * any clone was added. `--allow-new-clones=<language>` permits additions in
 * one language, for deliberate, reviewed duplication.
 */

import { readFile } from "node:fs/promises";
import path from "node:path";
import { baselineFile, loadScans, REPO_ROOT, runScan } from "./languages.ts";
import {
  type Baseline,
  BaselineSchema,
  type Clone,
  countByPair,
  evaluateBaseline,
  planUpdate,
} from "./ratchet.ts";
import { parseArguments, unownedBaselines } from "./arguments.ts";
import { readScan } from "./scan.ts";

type Measured = [language: string, clones: Clone[]][];

async function readBaseline(file: string): Promise<Baseline> {
  const text = await readFile(path.join(REPO_ROOT, file), "utf8");
  return BaselineSchema.parse(JSON.parse(text));
}

async function update(
  measured: Measured,
  allowed: Set<string>,
): Promise<string[]> {
  const plans = await Promise.all(
    measured.map(async ([language, clones]) => {
      const file = baselineFile(language);
      // A new language starts from nothing, so its clones need the flag too.
      const known = await Bun.file(path.join(REPO_ROOT, file)).exists();
      const baseline = known ? await readBaseline(file) : { pairs: {} };
      const plan = planUpdate(clones, baseline, allowed.has(language));
      return { file, language, ...plan };
    }),
  );
  const refused = plans.filter((plan) => plan.refusals.length > 0);
  if (refused.length > 0) {
    return [
      ...refused.flatMap((plan) => plan.refusals),
      `\nNothing was written: --update only lowers a baseline. Share the duplicated code, or, for deliberate, reviewed duplication, add ${refused.map((plan) => `--allow-new-clones=${plan.language}`).join(" ")}.`,
    ];
  }
  for (const { file, baseline } of plans) {
    await Bun.write(
      path.join(REPO_ROOT, file),
      `${JSON.stringify(baseline, null, 2)}\n`,
    );
  }
  console.log(`updated ${String(plans.length)} jscpd baselines`);
  return [];
}

async function check(measured: Measured): Promise<string[]> {
  const failures: string[] = [];
  for (const [language, clones] of measured) {
    const file = baselineFile(language);
    const evaluation = evaluateBaseline(clones, await readBaseline(file), file);
    console.log(
      `jscpd ${language}: ${String(clones.length)} clones across ${String(countByPair(clones).size)} file pairs`,
    );
    if (evaluation.failures.length === 0) continue;
    failures.push(`\n${language} (${file}):`, ...evaluation.failures);
    if (
      evaluation.increasedPairs.length > 0 &&
      !evaluation.likelyReattribution
    ) {
      failures.push(
        "Share the duplicated code instead of repeating it. Only deliberate, reviewed duplication belongs in the baseline.",
      );
    }
  }
  return failures;
}

async function main(): Promise<void> {
  const scans = await loadScans();
  const languages = scans.flatMap((scan) => Object.keys(scan.languages));
  const options = parseArguments(process.argv.slice(2), languages);
  const unowned = unownedBaselines(
    await Array.fromAsync(
      new Bun.Glob(".jscpd-baseline*.json").scan({ cwd: REPO_ROOT, dot: true }),
    ),
    languages.map((language) => baselineFile(language)),
  );
  // Turbo restores every scan report through dependsOn. Direct checks and
  // baseline updates always measure the sources themselves.
  const measure =
    !options.update && Bun.env["TURBO_HASH"] !== undefined ? readScan : runScan;
  const results = await Promise.all(scans.map((scan) => measure(scan)));
  const measured = results.flatMap((result) => [...result]);
  const failures = [
    ...unowned,
    ...(options.update
      ? await update(measured, options.allowNewClones)
      : await check(measured)),
  ];
  if (failures.length > 0) {
    for (const line of failures) console.error(line);
    console.error("\njscpd baseline ratchet failed");
    process.exit(1);
  }
  console.log("jscpd baseline ratchet passed");
}

if (import.meta.main) {
  await main();
}
