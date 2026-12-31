import {
  RenovateRankingSnapshotSchema,
  renovateTargetToVersion,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import { realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import { reconcile } from "./reconcile.ts";

async function read(file: string) {
  const root = process.cwd() + path.sep;
  if (!path.resolve(file).startsWith(root))
    throw new Error(`Outside checkout: ${file}`);
  if (!(await Bun.file(file).exists())) return;
  const resolved = await realpath(file);
  if (!resolved.startsWith(root)) throw new Error(`Outside checkout: ${file}`);
  return Bun.file(file).text();
}

function table(report: Awaited<ReturnType<typeof reconcile>>) {
  console.log(
    `Scan ${report.baseSha} at ${report.scannedAt} (${report.coverage} coverage)`,
  );
  for (const warning of [...report.warnings, ...(report.lookupWarnings ?? [])])
    console.log(warning);
  console.table(
    report.rows.map((row) => ({
      id: row.id.slice(0, 10),
      candidate: row.name,
      advisory: row.securityAdvisory?.maxSeverity ?? "—",
      age: row.releaseAge,
      versions: [...new Set(row.targets.map(renovateTargetToVersion))].join(
        ", ",
      ),
      status: row.status,
    })),
  );
  for (const row of report.rows) {
    if (row.status !== "unresolved") continue;
    console.log(`${row.id} ${row.name}\n  ${row.errors?.join("\n  ") ?? ""}`);
  }
  console.table([report.counts]);
  console.log("Advisory candidates", report.advisoryCounts);
}

export async function run(args: string[]) {
  const { values } = parseArgs({
    args,
    options: {
      baseline: { type: "string" },
      capture: { type: "string" },
      decisions: { type: "string" },
      json: { type: "boolean" },
    },
  });
  if (values.baseline === undefined) {
    throw new Error(
      "Expected --baseline <snapshot.json> [--capture <new.json> | --decisions <decisions.json>] [--json]",
    );
  }
  const raw = await Bun.file(values.baseline).text();
  const snapshot = RenovateRankingSnapshotSchema.parse(JSON.parse(raw));
  if (values.capture !== undefined) {
    if (values.decisions !== undefined)
      throw new Error("Cannot combine --capture and --decisions");
    await writeFile(values.capture, raw, { flag: "wx", mode: 0o600 });
    console.log(
      JSON.stringify({
        baseSha: snapshot.baseSha,
        coverage: snapshot.coverage,
        candidates: snapshot.candidates.length,
      }),
    );
    return 0;
  }
  const decisions: unknown =
    values.decisions === undefined
      ? undefined
      : await Bun.file(values.decisions).json();
  const report = await reconcile(snapshot, read, decisions);
  if (values.json === true) console.log(JSON.stringify(report));
  else table(report);
  return report.counts.unresolved === 0 ? 0 : 1;
}

if (import.meta.main) process.exitCode = await run(Bun.argv.slice(2));
