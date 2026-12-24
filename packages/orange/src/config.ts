import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod";
import { parseBase64UrlKey } from "./server/crypto.ts";

function emptyStringToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

const PortSchema = z.coerce.number().int().min(0).max(65_535);

const OriginSchema = z.url().refine(
  (value) => {
    const url = new URL(value);
    return (
      (url.protocol === "https:" || url.protocol === "http:") &&
      url.origin === value
    );
  },
  { message: "Must be an http(s) origin without path or trailing slash" },
);

const OptionalUrlSchema = z.preprocess(
  emptyStringToUndefined,
  z.url().optional(),
);

export const BootstrapSchema = z.object({
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: PortSchema.default(7450),
  ORANGE_INTERNAL_PORT: PortSchema.default(7451),
  ORANGE_METRICS_PORT: PortSchema.default(9470),
  ORANGE_PUBLIC_ORIGIN: z.preprocess(
    emptyStringToUndefined,
    OriginSchema.default("http://127.0.0.1:7450"),
  ),
  ENVIRONMENT: z
    .enum(["production", "beta", "development", "test"])
    .default("production"),
  DATABASE_URL: OptionalUrlSchema,
  ERRORS_DSN: OptionalUrlSchema,
  ORANGE_COOKIE_ENCRYPTION_KEY: z.preprocess(
    emptyStringToUndefined,
    z.string().min(1).optional(),
  ),
  ORANGE_SESSION_HMAC_KEY: z.preprocess(
    emptyStringToUndefined,
    z.string().min(1).optional(),
  ),
  ORANGE_MACHINE_TOKEN: z.preprocess(
    emptyStringToUndefined,
    z.string().min(16).optional(),
  ),
  ORANGE_FIXTURE_MODE: z.preprocess(
    emptyStringToUndefined,
    z.enum(["0", "1"]).default("0"),
  ),
  FEATURE_FLAGS_MODE: z.preprocess(
    emptyStringToUndefined,
    FeatureFlagModeSchema.default("disabled"),
  ),
  FLAGS_DEPLOYMENT: z.string().min(1).default("orange/prod"),
  BUGSINK_DSN: z.preprocess(emptyStringToUndefined, z.url().optional()),
  ANALYTICS_INGEST_URL: z.preprocess(
    emptyStringToUndefined,
    z.url().optional(),
  ),
  ANALYTICS_SITE_KEY: z.preprocess(
    emptyStringToUndefined,
    z.string().min(1).default("orange"),
  ),
  ANALYTICS_WRITE_TOKEN: z.preprocess(
    emptyStringToUndefined,
    z.string().min(1).optional(),
  ),
  LLM_GATEWAY_URL: z.preprocess(emptyStringToUndefined, z.url().optional()),
  LLM_GATEWAY_API_KEY: z.preprocess(
    emptyStringToUndefined,
    z.string().min(1).optional(),
  ),
  LLM_GATEWAY_CALLER: z.preprocess(
    emptyStringToUndefined,
    z.string().min(1).default("orange"),
  ),
  VERSION: z.preprocess(emptyStringToUndefined, z.string().min(1).optional()),
  OTEL_EXPORTER_OTLP_ENDPOINT: OptionalUrlSchema,
});

export type Bootstrap = z.infer<typeof BootstrapSchema>;

const DEV_FALLBACK_COOKIE_KEY = Buffer.alloc(32, 0x41).toString("base64url");
const DEV_FALLBACK_SESSION_KEY = Buffer.alloc(32, 0x42).toString("base64url");
const DEV_FALLBACK_MACHINE_TOKEN = "hn-local-dev-machine-token-00000000";

export type ResolvedRuntimeSecrets = {
  readonly cookieEncryptionKey: Buffer;
  readonly sessionHmacKey: Buffer;
  readonly machineToken: string;
};

export function loadBootstrap(
  env: Readonly<Record<string, unknown>> = Bun.env,
): Bootstrap {
  const parsed = BootstrapSchema.parse(env);
  if (
    parsed.ENVIRONMENT === "production" &&
    parsed.ORANGE_FIXTURE_MODE === "1"
  ) {
    throw new Error("ORANGE_FIXTURE_MODE=1 is forbidden in production");
  }
  const ports = new Set([
    parsed.PORT,
    parsed.ORANGE_INTERNAL_PORT,
    parsed.ORANGE_METRICS_PORT,
  ]);
  if (
    parsed.PORT !== 0 &&
    parsed.ORANGE_INTERNAL_PORT !== 0 &&
    parsed.ORANGE_METRICS_PORT !== 0 &&
    ports.size !== 3
  ) {
    throw new Error(
      "PORT, ORANGE_INTERNAL_PORT, and ORANGE_METRICS_PORT must differ",
    );
  }
  return parsed;
}

export function resolveRuntimeSecrets(
  config: Bootstrap,
): ResolvedRuntimeSecrets {
  const allowDevFallbacks =
    config.ENVIRONMENT === "development" ||
    config.ENVIRONMENT === "test" ||
    config.ORANGE_FIXTURE_MODE === "1";

  const rawCookieKey =
    config.ORANGE_COOKIE_ENCRYPTION_KEY ??
    (allowDevFallbacks ? DEV_FALLBACK_COOKIE_KEY : undefined);
  const rawSessionKey =
    config.ORANGE_SESSION_HMAC_KEY ??
    (allowDevFallbacks ? DEV_FALLBACK_SESSION_KEY : undefined);
  const machineToken =
    config.ORANGE_MACHINE_TOKEN ??
    (allowDevFallbacks ? DEV_FALLBACK_MACHINE_TOKEN : undefined);

  if (rawCookieKey === undefined) {
    throw new Error("ORANGE_COOKIE_ENCRYPTION_KEY is required");
  }
  if (rawSessionKey === undefined) {
    throw new Error("ORANGE_SESSION_HMAC_KEY is required");
  }
  if (machineToken === undefined) {
    throw new Error("ORANGE_MACHINE_TOKEN is required");
  }

  return {
    cookieEncryptionKey: parseBase64UrlKey(
      rawCookieKey,
      "ORANGE_COOKIE_ENCRYPTION_KEY",
    ),
    sessionHmacKey: parseBase64UrlKey(rawSessionKey, "ORANGE_SESSION_HMAC_KEY"),
    machineToken,
  };
}

export type HnBehaviorConfig = {
  readonly loginEnabled: () => Promise<boolean>;
  readonly writesEnabled: () => Promise<boolean>;
  readonly rankSnapshotEnabled: () => Promise<boolean>;
  readonly loginAllowlist: () => Promise<readonly string[]>;
  readonly categorizationEnabled: () => Promise<boolean>;
  readonly customCategoriesEnabled: () => Promise<boolean>;
  readonly articleEnrichmentEnabled: () => Promise<boolean>;
};

export function createBehaviorConfig(useFlags: boolean): HnBehaviorConfig {
  const cfg = defineConfig({
    definition: {
      loginEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault("orange-login-enabled", "prod"),
        names: { flag: "orange-login-enabled" },
      },
      writesEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault("orange-writes-enabled", "prod"),
        names: { flag: "orange-writes-enabled" },
      },
      rankSnapshotEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault("orange-rank-snapshot-enabled", "prod"),
        names: { flag: "orange-rank-snapshot-enabled" },
      },
      loginAllowlist: {
        schema: flagValueSchema("orange-login-allowlist"),
        sources: ["flag", "default"],
        default: [],
        names: { flag: "orange-login-allowlist" },
      },
      categorizationEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault("orange-categorization-enabled", "prod"),
        names: { flag: "orange-categorization-enabled" },
      },
      customCategoriesEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(
          "orange-custom-categories-enabled",
          "prod",
        ),
        names: { flag: "orange-custom-categories-enabled" },
      },
      articleEnrichmentEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(
          "orange-article-enrichment-enabled",
          "prod",
        ),
        names: { flag: "orange-article-enrichment-enabled" },
      },
    },
    sources: useFlags
      ? {
          flag: createFlagConfigSource({
            targetingKey: "orange",
            kinds: {
              loginEnabled: "boolean",
              writesEnabled: "boolean",
              rankSnapshotEnabled: "boolean",
              loginAllowlist: flagValueKind("orange-login-allowlist"),
              categorizationEnabled: "boolean",
              customCategoriesEnabled: "boolean",
              articleEnrichmentEnabled: "boolean",
            },
          }),
        }
      : {},
    hooks: {
      onSourceError: () => {
        console.warn("Could not resolve @shepherdjerred/orange flag source");
      },
    },
  });

  return {
    loginEnabled: () => cfg.value("loginEnabled"),
    writesEnabled: () => cfg.value("writesEnabled"),
    rankSnapshotEnabled: () => cfg.value("rankSnapshotEnabled"),
    loginAllowlist: () => cfg.value("loginAllowlist"),
    categorizationEnabled: () => cfg.value("categorizationEnabled"),
    customCategoriesEnabled: () => cfg.value("customCategoriesEnabled"),
    articleEnrichmentEnabled: () => cfg.value("articleEnrichmentEnabled"),
  };
}
