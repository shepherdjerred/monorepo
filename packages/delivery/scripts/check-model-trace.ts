/**
 * Checks `docs/model-trace.json` against `docs/model.md` and `src/`. See
 * `model-trace.ts` for the rules. `--json` prints the measured summary.
 */

import { fileURLToPath } from "node:url";
import { checkTrace, TraceFileSchema, type TracedFile } from "./model-trace.ts";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));

async function readSources(): Promise<TracedFile[]> {
  const files: TracedFile[] = [];
  const glob = new Bun.Glob("src/**/*.{ts,tsx}");
  for await (const relativePath of glob.scan({
    cwd: packageRoot,
    onlyFiles: true,
  })) {
    files.push({
      path: relativePath.replaceAll("\\", "/"),
      text: await Bun.file(`${packageRoot}${relativePath}`).text(),
    });
  }
  return files.toSorted((left, right) => left.path.localeCompare(right.path));
}

async function main(): Promise<void> {
  const modelText = await Bun.file(`${packageRoot}docs/model.md`).text();
  const trace = TraceFileSchema.parse(
    await Bun.file(`${packageRoot}docs/model-trace.json`).json(),
  );
  const { problems, summary } = checkTrace({
    modelText,
    trace,
    files: await readSources(),
  });
  if (process.argv.includes("--json")) {
    await Bun.write(Bun.stdout, `${JSON.stringify(summary, null, 2)}\n`);
  }
  if (problems.length > 0) {
    throw new Error(
      `Delivery requirement trace (docs/model-trace.json) is out of date:\n${problems.map((problem) => `- ${problem}`).join("\n")}`,
    );
  }
  await Bun.write(
    Bun.stdout,
    `model-trace: ${String(summary.citedInSource)}/${String(summary.definedIds)} IDs cited in source; ${String(summary.uncitedUnits.length)}/${String(summary.units)} infrastructure directories cite none; ${String(summary.untested.length)}/${String(summary.invariants)} invariants have no titled test.\n`,
  );
}

if (import.meta.main) {
  await main();
}
