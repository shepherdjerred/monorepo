/** Each Turbo dependency publishes only normalized paths, ranges and counts. */
import path from "node:path";
import { z } from "zod";
import { loadScans, REPO_ROOT, runScan } from "./languages.ts";
import type { Clone } from "./ratchet.ts";

type Scan = Awaited<ReturnType<typeof loadScans>>[number];

export function scanName(scan: Scan): string {
  return Object.keys(scan.languages).join("-");
}

function reportPath(scan: Scan): string {
  return path.join(REPO_ROOT, ".cache", "jscpd", scanName(scan) + ".json");
}

const Report = z.record(
  z.string(),
  z.array(
    z.object({
      pair: z.string(),
      tokens: z.number().int().nonnegative(),
      firstFile: z.string(),
      firstRange: z.string(),
      secondFile: z.string(),
      secondRange: z.string(),
    }),
  ),
);

export async function readScan(scan: Scan): Promise<Map<string, Clone[]>> {
  const report = Report.parse(await Bun.file(reportPath(scan)).json());
  if (Object.keys(report).join("-") !== scanName(scan)) {
    throw new Error(`Unexpected languages in ${reportPath(scan)}`);
  }
  return new Map(Object.entries(report));
}

if (import.meta.main) {
  const name = process.argv[2];
  const scans = await loadScans();
  const scan = scans.find((candidate) => scanName(candidate) === name);
  if (!scan) throw new Error(`Unknown jscpd scan: ${String(name)}`);
  const result = await runScan(scan);
  await Bun.write(reportPath(scan), JSON.stringify(Object.fromEntries(result)));
}
