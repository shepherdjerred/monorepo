// Namespace every Playwright and Vitest browser-mode JUnit report in place so
// its testsuite/name and testcase/classname carry the `<workspace>::` prefix
// that run-ci-test.ts adds to every manifest-driven report.
//
// The report basenames `playwright.xml`, `vitest-browser.xml`, and
// `playwright-shard-*.xml` (used by the sharded Scout design audit) are unique
// to the browser lanes (no manifest step uses them), so globbing them never
// double-namespaces an already-prefixed manifest report. The manifest maps each
// report directory back to its package name for the prefix; an unknown
// directory fails fast.
import path from "node:path";
import { mkdir } from "node:fs/promises";
import { Glob } from "bun";
import { namespaceJUnit, sanitizeWorkspace } from "./ci-reporting.ts";
import { loadTestManifest } from "./test-manifest-schema.ts";

const BROWSER_REPORT_GLOBS = [
  "**/playwright.xml",
  "**/vitest-browser.xml",
  "**/playwright-shard-*.xml",
] as const;

if (process.argv[2] === "--file") {
  const [reportPath, workspace] = process.argv.slice(3);
  if (
    reportPath === undefined ||
    workspace === undefined ||
    reportPath.length === 0 ||
    workspace.length === 0
  ) {
    throw new Error(
      "Usage: bun scripts/ci/namespace-playwright-reports.ts --file <report-path> <workspace>",
    );
  }
  const file = Bun.file(reportPath);
  if (!(await file.exists()) || file.size === 0) {
    throw new Error(`JUnit report missing or empty: ${reportPath}`);
  }
  await Bun.write(reportPath, namespaceJUnit(await file.text(), workspace));
  console.log(`namespaced ${reportPath} with ${workspace}::`);
  process.exit(0);
}

const reportsRoot =
  process.argv[2] ?? path.join(process.cwd(), ".ci-reports", "junit");

const manifest = await loadTestManifest(
  path.resolve(import.meta.dir, "..", ".."),
);
const packagesByReportDirectory = new Map(
  [...manifest.workspaces, ...manifest.separateTests].map((entry) => [
    sanitizeWorkspace(entry.package),
    entry.package,
  ]),
);

let namespaced = 0;
const seen = new Set<string>();
// A fully cached browser run has no freshly written JUnit reports. The runner
// still records the cache hits in its selection report and writes an empty
// report index, so the namespace pass must accept an absent report directory.
await mkdir(reportsRoot, { recursive: true });
for (const pattern of BROWSER_REPORT_GLOBS) {
  for await (const relative of new Glob(pattern).scan(reportsRoot)) {
    if (seen.has(relative)) continue;
    seen.add(relative);
    const reportDirectory = relative.split(/[\\/]/)[0];
    const workspace =
      reportDirectory === undefined
        ? undefined
        : packagesByReportDirectory.get(reportDirectory);
    if (workspace === undefined) {
      throw new Error(
        `Playwright report belongs to an unknown workspace: ${relative}`,
      );
    }
    const reportPath = path.join(reportsRoot, relative);
    await Bun.write(
      reportPath,
      namespaceJUnit(await Bun.file(reportPath).text(), workspace),
    );
    console.log(`namespaced ${relative} with ${workspace}::`);
    namespaced += 1;
  }
}
console.log(`namespaced ${namespaced.toString()} browser report(s)`);
