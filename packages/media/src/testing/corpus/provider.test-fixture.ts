import { fileURLToPath } from "node:url";
import { loadCorpus } from "./load.ts";

const instant = "2026-07-01T12:00:00.000Z";
export function observed(seeders: number) {
  return {
    firstSeenAt: instant,
    evaluatedAt: instant,
    observedAt: instant,
    seeders,
    enabled: true,
    rejected: false,
    policy: {
      priority: 20,
      minimumSeeders: 1,
      delaySeconds: 0,
      bypassAtHighestQuality: false,
    },
  };
}

export async function fixture() {
  const loaded = await loadCorpus(
    fileURLToPath(new URL("seeds/manifest.json", import.meta.url)),
  );
  const entry = loaded.manifest.cases[0];
  if (entry === undefined) throw new Error("Authored baseline missing");
  const baseline = await loaded.readCase(entry);
  const [web, remux] = baseline.input.candidates;
  if (web === undefined || remux === undefined)
    throw new Error("Movie listings missing");
  return { baseline, web, remux };
}
