import { parseArgs } from "node:util";
import { readFile } from "node:fs/promises";
import { historySnapshot } from "#testing/corpus/history-snapshot.ts";
import { historyScorecard } from "#testing/corpus/history.ts";
import { simulateRecovery } from "#testing/corpus/recovery.ts";

// Read only the explicit projection from history.sql. An optional private
// Radarr catalog can arrive over a pipe. No API client or DB credentials.
async function main() {
  const { values } = parseArgs({
    options: { "radarr-catalog": { type: "string" } },
    strict: true,
    allowPositionals: false,
  });
  const path = values["radarr-catalog"];
  const input: unknown = JSON.parse(await Bun.stdin.text());
  const catalog: unknown =
    path === undefined ? undefined : JSON.parse(await readFile(path, "utf8"));
  const observed = historyScorecard(historySnapshot(input, catalog));
  process.stdout.write(
    `${JSON.stringify({ observed, simulated: simulateRecovery() })}\n`,
  );
}

try {
  await main();
} catch {
  // JSON and schema errors may contain private inputs.
  console.error(
    "History replay failed. Check the reviewed data projection and source binding.",
  );
  process.exitCode = 1;
}
