import { z } from "zod";

const AnalyticsSitesRegistrySchema = z.object({
  sites: z.array(z.unknown()),
});

/** Reads the authoritative analytics-sites registry from repository config. */
export async function readAnalyticsSiteCount(): Promise<number> {
  const registry = AnalyticsSitesRegistrySchema.parse(
    await Bun.file(
      new URL("../../../../config/analytics-sites.json", import.meta.url),
    ).json(),
  );
  return registry.sites.length;
}
