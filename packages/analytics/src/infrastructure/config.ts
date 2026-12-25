import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "@shepherdjerred/config";
import { createEnvSource } from "@shepherdjerred/config/sources/env.ts";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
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
  return typeof value === "string" && value.trim() === "" ? undefined : value;
}

const optionalNonEmptyString = z.preprocess(
  emptyToUndefined,
  z.string().min(1).optional(),
);
const tcpPortNumber = z.coerce.number().int().min(0).max(65_535);

export const DATABASE_URL_REQUIRED_MESSAGE =
  "DATABASE_URL is required: analytics stores events in PostgreSQL (use `bun run dev -- --fixture` for the in-memory console)";

export const BootstrapSchema = z.object({
  DATABASE_URL: z.preprocess(
    emptyToUndefined,
    z.string({ error: DATABASE_URL_REQUIRED_MESSAGE }).pipe(z.url()),
  ),
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: tcpPortNumber.default(DEFAULT_ADMIN_PORT),
  ANALYTICS_INGEST_PORT: z.preprocess(
    emptyToUndefined,
    tcpPortNumber.optional(),
  ),
  ANALYTICS_INTERNAL_TOKEN: optionalNonEmptyString,
  ANALYTICS_INGEST_TOKEN: optionalNonEmptyString,
  ANALYTICS_CLIENT_ROOT: optionalNonEmptyString,
  ANALYTICS_SITES_CONFIG_PATH: optionalNonEmptyString,
  ANALYTICS_TRACKER_BUNDLE_PATH: optionalNonEmptyString,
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

export function analyticsBehaviorConfig(options?: {
  readonly flagsEnabled?: boolean;
  readonly env?: Readonly<Record<string, string | undefined>>;
}) {
  const flagsEnabled = options?.flagsEnabled === true;
  const env = options?.env ?? Bun.env;
  return defineConfig({
    definition: {
      ingestEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"] as const,
        default: true,
        names: { flag: "analytics-ingest-enabled" },
      },
      consoleCaptureEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"] as const,
        default: true,
        names: { flag: "analytics-console-capture-enabled" },
      },
      sqlExplorerEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"] as const,
        default: true,
        names: { flag: "analytics-sql-explorer-enabled" },
      },
      dailyRowLimit: {
        schema: flagValueSchema("analytics-daily-row-limit"),
        sources: ["flag", "env", "default"] as const,
        default: 250_000,
        names: {
          flag: "analytics-daily-row-limit",
          env: "ANALYTICS_DAILY_ROW_LIMIT",
        },
      },
    },
    sources: {
      env: createEnvSource(env),
      ...(flagsEnabled
        ? {
            flag: createFlagConfigSource({
              targetingKey: "analytics",
              kinds: {
                ingestEnabled: "boolean",
                consoleCaptureEnabled: "boolean",
                sqlExplorerEnabled: "boolean",
                dailyRowLimit: flagValueKind("analytics-daily-row-limit"),
              },
            }),
          }
        : {}),
    },
    hooks: {
      onSourceError: () => {
        console.warn("Could not resolve analytics config source");
      },
    },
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
