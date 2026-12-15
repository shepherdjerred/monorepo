#!/usr/bin/env bun
/**
 * Namespace a single JUnit XML report in place with `<workspace>::`.
 * Used by standalone CI test lanes (`alert-dashboard-sqlite`, `docker-e2e`,
 * `paper-smoke-nightly`) whose Vitest commands write directly to `.ci-reports/junit/`.
 */
import { namespaceJUnit } from "./ci-reporting.ts";

const [reportPath, workspace] = process.argv.slice(2);
if (
  reportPath === undefined ||
  workspace === undefined ||
  reportPath.length === 0 ||
  workspace.length === 0
) {
  throw new Error(
    "Usage: bun scripts/ci/namespace-junit-file.ts <report-path> <workspace>",
  );
}

const file = Bun.file(reportPath);
if (!(await file.exists()) || file.size === 0) {
  throw new Error(`JUnit report missing or empty: ${reportPath}`);
}
await Bun.write(reportPath, namespaceJUnit(await file.text(), workspace));
console.log(`namespaced ${reportPath} with ${workspace}::`);
