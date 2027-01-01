import { defineConfig } from "@shepherdjerred/config";
import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import { providerCredentialsFromEnv } from "@shepherdjerred/llm-runtime";
import { z } from "zod";

const optionalUrl = () =>
  z.preprocess((val) => (val === "" ? undefined : val), z.url().optional());

const optionalNonEmpty = () =>
  z.preprocess(
    (val) => (val === "" ? undefined : val),
    z.string().min(1).optional(),
  );

export const BootstrapSchema = z.object({
  DATABASE_URL: z.url({ error: "DATABASE_URL must be a PostgreSQL URL" }),
  ERRORS_DSN: optionalUrl(),
  SIMPLEFIN_ACCESS_URL: optionalUrl(),
  /** A SnapTrade Personal key needs no user ID or user secret. */
  SNAPTRADE_CLIENT_ID: optionalNonEmpty(),
  SNAPTRADE_CONSUMER_KEY: optionalNonEmpty(),
  WALLETFEED_HMAC_SECRET: optionalNonEmpty(),
  FINANCE_INTERNAL_TOKEN: optionalNonEmpty(),
  FINANCE_CLIENT_ROOT: optionalNonEmpty(),
  OTEL_EXPORTER_OTLP_ENDPOINT: optionalUrl(),
  VERSION: optionalNonEmpty(),
  FEATURE_FLAGS_MODE: z.preprocess(
    (val) => (val === "" ? undefined : val),
    FeatureFlagModeSchema.optional(),
  ),
  FLAGS_DEPLOYMENT: z.string().min(1).default("finance/prod"),
  ENVIRONMENT: z
    .enum(["production", "beta", "development", "test"])
    .default("production"),
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(0).max(65_535).default(7495),
});
export type Bootstrap = z.infer<typeof BootstrapSchema>;

export function loadBootstrap(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Bootstrap {
  return BootstrapSchema.parse(env);
}

export function resolveClientRoot(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): string | undefined {
  const clientRoot = env["FINANCE_CLIENT_ROOT"]?.trim();
  return clientRoot !== undefined && clientRoot.length > 0
    ? clientRoot
    : undefined;
}

export function loadGatewayCredentials(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
) {
  return providerCredentialsFromEnv(env, { caller: "finance" });
}

/** Limits for one model categorization run (`src/enrichment/llm`). */
const LlmCategorizerLimitsSchema = z.strictObject({
  maxConcurrency: z.int().min(1).max(8),
  maxCallsPerRun: z.int().positive(),
  maxCostUsdPerRun: z.number().positive(),
  largeAmountCents: z.int().positive(),
  callTimeoutMs: z.int().positive(),
  startWindowMs: z.int().positive(),
  batchTimeoutMs: z.int().positive(),
});

export function createBehaviorConfig() {
  return defineConfig({
    definition: {
      telemetryEnabled: {
        schema: z.boolean(),
        sources: ["default"],
        default: true,
      },
      llmCategorizerLimits: {
        schema: LlmCategorizerLimitsSchema,
        sources: ["default"],
        // Below the daily budget of the `finance` key in packages/llm-policy.
        default: {
          maxConcurrency: 4,
          maxCallsPerRun: 1500,
          maxCostUsdPerRun: 2,
          largeAmountCents: 50_000,
          callTimeoutMs: 90_000,
          // The worker waits 290 seconds for a batch, so this leaves time to
          // save it.
          startWindowMs: 120_000,
          batchTimeoutMs: 210_000,
        },
      },
    },
    sources: {},
  });
}
