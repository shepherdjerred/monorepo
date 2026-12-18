import { z } from "zod";

const AnalyticsSiteEntrySchema = z.object({
  key: z.string(),
  hostname: z.string(),
});

const AnalyticsSitesRegistrySchema = z.object({
  sites: z.array(AnalyticsSiteEntrySchema),
});

type AnalyticsSiteEntry = z.infer<typeof AnalyticsSiteEntrySchema>;

const ANALYTICS_SITES_URL = new URL(
  "../../../../config/analytics-sites.json",
  import.meta.url,
);

/** Reads the authoritative analytics-sites registry from repository config. */
export async function readAnalyticsSites(): Promise<
  readonly AnalyticsSiteEntry[]
> {
  const registry = AnalyticsSitesRegistrySchema.parse(
    await Bun.file(ANALYTICS_SITES_URL).json(),
  );
  return registry.sites;
}

/** The number of sites in the analytics-sites registry. */
export async function readAnalyticsSiteCount(): Promise<number> {
  const sites = await readAnalyticsSites();
  return sites.length;
}
