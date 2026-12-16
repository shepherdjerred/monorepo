import { z } from "zod";

const ANALYTICS_REGISTRY_PATH = "config/analytics-sites.json";
const AnalyticsRegistrySchema = z
  .object({
    provider: z.literal("first-party"),
    projectToken: z.string().regex(/^sjw_[A-Za-z0-9]+$/),
    ingestHost: z.literal("https://t.sjer.red"),
    internalIngestUrl: z.literal(
      "http://analytics-ingest.analytics.svc.cluster.local:7461",
    ),
    sites: z.array(
      z.object({
        key: z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/),
        hostname: z.string().min(1),
        /** Other hostnames that serve the same site and tracker. */
        aliases: z.array(z.string().min(1)).min(1).optional(),
        captureFriction: z.boolean(),
        marketing: z
          .object({
            pinterestTagId: z.string().min(1),
            redditPixelId: z.string().min(1),
          })
          .optional(),
      }),
    ),
    excludedHosts: z
      .array(
        z.object({
          hostname: z.string().min(1),
          classification: z.enum([
            "non-js-static",
            "binary-archive",
            "retired-redirect",
          ]),
          reason: z.string().min(1),
        }),
      )
      .optional(),
  })
  .superRefine((registry, context) => {
    const hostnames = new Set<string>();
    const siteKeys = new Set<string>();
    for (const site of registry.sites) {
      for (const hostname of [site.hostname, ...(site.aliases ?? [])]) {
        if (hostnames.has(hostname)) {
          context.addIssue({
            code: "custom",
            path: ["sites"],
            message: `Duplicate analytics hostname: ${hostname}`,
          });
        }
        hostnames.add(hostname);
      }
      if (siteKeys.has(site.key)) {
        context.addIssue({
          code: "custom",
          path: ["sites"],
          message: `Duplicate analytics site key: ${site.key}`,
        });
      }
      siteKeys.add(site.key);
    }
    const scoutProd = registry.sites.find((site) => site.key === "scout-prod");
    if (scoutProd?.marketing === undefined) {
      context.addIssue({
        code: "custom",
        path: ["sites"],
        message: "scout-prod must declare its public marketing identifiers",
      });
    }
  });
type AnalyticsRegistry = z.infer<typeof AnalyticsRegistrySchema>;

export function parseAnalyticsRegistry(input: unknown): AnalyticsRegistry {
  return AnalyticsRegistrySchema.parse(input);
}

export type ScoutAnalyticsSite = {
  projectToken: string;
  ingestHost: "https://t.sjer.red";
  internalIngestUrl: "http://analytics-ingest.analytics.svc.cluster.local:7461";
  key: string;
  domain: string;
  captureFriction: boolean;
  marketing: { pinterestTagId: string; redditPixelId: string } | undefined;
};

export function selectScoutAnalyticsSite(
  registryRaw: unknown,
  flavor: "prod" | "beta",
): ScoutAnalyticsSite {
  const registry = parseAnalyticsRegistry(registryRaw);
  const domain =
    flavor === "prod" ? "scout-for-lol.com" : "beta.scout-for-lol.com";
  const matchingSites = registry.sites.filter(
    (candidate) => candidate.hostname === domain,
  );
  if (matchingSites.length !== 1) {
    throw new Error(
      `Analytics registry must have exactly one site for ${domain}`,
    );
  }
  const site = matchingSites[0];
  if (site === undefined) {
    throw new Error(`Analytics registry has no site for ${domain}`);
  }
  return {
    projectToken: registry.projectToken,
    ingestHost: registry.ingestHost,
    internalIngestUrl: registry.internalIngestUrl,
    key: site.key,
    domain: site.hostname,
    captureFriction: site.captureFriction,
    marketing: site.marketing,
  };
}

export async function readScoutAnalyticsSite(
  repositoryRoot: string,
  flavor: "prod" | "beta",
): Promise<ScoutAnalyticsSite> {
  const registryRaw: unknown = JSON.parse(
    await Bun.file(`${repositoryRoot}/${ANALYTICS_REGISTRY_PATH}`).text(),
  );
  return selectScoutAnalyticsSite(registryRaw, flavor);
}

export function requireMarketingIdentifiers(site: ScoutAnalyticsSite): {
  pinterestTagId: string;
  redditPixelId: string;
} {
  if (site.marketing === undefined) {
    throw new Error("Scout production marketing identifiers are missing");
  }
  return site.marketing;
}
