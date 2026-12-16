import { readFileSync } from "node:fs";
import { z } from "zod";

const AnalyticsSiteEntrySchema = z.object({
  key: z.string(),
  hostname: z.string(),
});

const AnalyticsSitesRegistrySchema = z.object({
  sites: z.array(AnalyticsSiteEntrySchema),
});

export type AnalyticsSiteEntry = z.infer<typeof AnalyticsSiteEntrySchema>;

const ANALYTICS_SITES_URL = new URL(
  "../../../../config/analytics-sites.json",
  import.meta.url,
);

/** Synchronously reads the authoritative analytics-sites registry from repository config. */
export function readAnalyticsSitesSync(): readonly AnalyticsSiteEntry[] {
  const raw = readFileSync(ANALYTICS_SITES_URL, "utf8");
  return AnalyticsSitesRegistrySchema.parse(JSON.parse(raw)).sites;
}

/** Reads the authoritative analytics-sites registry from repository config. */
export async function readAnalyticsSiteCount(): Promise<number> {
  const registry = AnalyticsSitesRegistrySchema.parse(
    await Bun.file(ANALYTICS_SITES_URL).json(),
  );
  return registry.sites.length;
}
