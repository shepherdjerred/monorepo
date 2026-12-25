#!/usr/bin/env bun

/**
 * Every workspace with tests has a coverage figure or an exemption with a
 * reason in `.coverage-baseline.json`, and no figure drops without a reason.
 * It runs no test: the nightly compares the figures with measured coverage
 * (`scripts/tools/coverage-ratchet.ts`).
 *
 *   bun run check-coverage-baseline
 */

import path from "node:path";

import { loadTestManifest } from "../../ci/test-manifest-schema.ts";
import {
  BASELINE_FILE,
  CoverageBaselineSchema,
  readCoverageBaseline,
} from "../../lib/lcov/baseline.ts";
import { trackedExistingFiles } from "../../lib/tracked-files.ts";
import { resolveChangeBase, textAt } from "../../tools/change-scope.ts";
import { registryViolations } from "./registry.ts";

const root = path.resolve(import.meta.dir, "../../..");
process.chdir(root);

const base = await resolveChangeBase("check-coverage-baseline", root, Bun.env);
const baseText = await textAt(root, base, BASELINE_FILE);
const baseline = await readCoverageBaseline(root);
const violations = registryViolations({
  manifest: await loadTestManifest(root),
  files: await trackedExistingFiles(),
  baseline,
  base:
    baseText === undefined
      ? undefined
      : CoverageBaselineSchema.parse(JSON.parse(baseText)),
});
if (violations.length > 0) {
  console.error(
    `check-coverage-baseline: ${String(violations.length)} violation(s)\n`,
  );
  for (const violation of violations) console.error(`  ${violation}\n`);
  process.exit(1);
}
console.log(
  `${String(Object.keys(baseline.workspaces).length)} workspaces with a coverage figure, ${String(Object.keys(baseline.exemptions).length)} exempt with a reason.`,
);
