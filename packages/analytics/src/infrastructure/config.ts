import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@shepherdjerred/config";
import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import { z } from "zod";
import { normalizeIngestEndpoint } from "@shepherdjerred/analytics-client/shared";
import {
  buildSitesCatalog,
  type ResolvedSitesCatalog,
} from "#domain/sites-config.ts";
import {
  DEFAULT_ADMIN_PORT,
  DEFAULT_PUBLIC_INGEST_ORIGIN,
  DEFAULT_TAILNET_CONSOLE_ORIGIN,
} from "#shared/ingest-contract.ts";

function emptyToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

const optionalNonEmptyString = z.preprocess(
  emptyToUndefined,
  z.string().min(1).optional(),
);
const tcpPortNumber = z.coerce.number().int().min(0).max(65_535);

export const BootstrapSchema = z.object({
  DATABASE_URL: z.preprocess(emptyToUndefined, z.url().optional()),
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: tcpPortNumber.default(DEFAULT_ADMIN_PORT),
  ANALYTICS_INGEST_PORT: z.preprocess(
    emptyToUndefined,
    tcpPortNumber.optional(),
  ),
  ANALYTICS_INTERNAL_TOKEN: optionalNonEmptyString,
  ANALYTICS_INGEST_TOKEN: optionalNonEmptyString,
  ANALYTICS_SITES_CONFIG_PATH: optionalNonEmptyString,
  ANALYTICS_TRACKER_BUNDLE_PATH: optionalNonEmptyString,
  ANALYTICS_DAILY_ROW_LIMIT: z.coerce
    .number()
    .int()
    .positive()
    .default(250_000),
  PUBLIC_INGEST_ORIGIN: z
    .url()
    .default(DEFAULT_PUBLIC_INGEST_ORIGIN)
    .transform(normalizeIngestEndpoint),
  CONSOLE_PUBLIC_ORIGIN: z.url().default(DEFAULT_TAILNET_CONSOLE_ORIGIN),
  FEATURE_FLAGS_MODE: z.preprocess(
    emptyToUndefined,
    FeatureFlagModeSchema.optional(),
  ),
  ENVIRONMENT: z
    .enum(["production", "beta", "development", "test"])
    .default("production"),
});
export type Bootstrap = z.infer<typeof BootstrapSchema>;

export function analyticsBehaviorConfig() {
  return defineConfig({
    definition: {
      ingestEnabled: {
        schema: z.boolean(),
        sources: ["default"] as const,
        default: true,
      },
      sqlExplorerEnabled: {
        schema: z.boolean(),
        sources: ["default"] as const,
        default: true,
      },
    },
    sources: {},
  });
}

const DEFAULT_SITES_CONFIG_PATH = path.resolve(
  import.meta.dir,
  "../../../../config/analytics-sites.json",
);

export const DEFAULT_TRACKER_BUNDLE_PATH = (() => {
  try {
    return fileURLToPath(
      import.meta.resolve("@shepherdjerred/analytics-client/iife"),
    );
  } catch {
    return path.resolve(import.meta.dir, "../../../analytics-client/dist/t.js");
  }
})();

export async function loadSitesCatalog(
  configPath?: string,
): Promise<ResolvedSitesCatalog> {
  const resolved = configPath ?? DEFAULT_SITES_CONFIG_PATH;
  const file = Bun.file(resolved);
  if (!(await file.exists())) {
    return buildSitesCatalog({ sites: [] });
  }
  const raw: unknown = await file.json();
  return buildSitesCatalog(raw);
}
