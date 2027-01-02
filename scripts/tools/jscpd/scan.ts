/** Each Turbo dependency publishes only normalized paths, ranges and counts. */
import path from "node:path";
import { z } from "zod";
import { loadScans, REPO_ROOT, runScan } from "./languages.ts";
import type { Clone } from "./ratchet.ts";

type Scan = Awaited<ReturnType<typeof loadScans>>[number];

export function scanName(scan: Scan): string {
  return Object.keys(scan.languages).join("-");
}

function reportPath(scan: Scan, root: string): string {
  return path.join(root, ".cache", "jscpd", scanName(scan) + ".json");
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

export async function readScan(
  scan: Scan,
  root = REPO_ROOT,
): Promise<Map<string, Clone[]>> {
  const file = reportPath(scan, root);
  const report = Report.parse(await Bun.file(file).json());
  if (Object.keys(report).join("-") !== scanName(scan)) {
    throw new Error(`Unexpected languages in ${file}`);
  }
  return new Map(Object.entries(report));
}

export async function writeScan(name: string | undefined, root = REPO_ROOT) {
  const scans = await loadScans();
  const scan = scans.find((candidate) => scanName(candidate) === name);
  if (!scan) throw new Error(`Unknown jscpd scan: ${String(name)}`);
  const result = await runScan(scan, root);
  await Bun.write(
    reportPath(scan, root),
    JSON.stringify(Object.fromEntries(result)),
  );
}

if (import.meta.main) await writeScan(process.argv[2]);
