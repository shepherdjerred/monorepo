import { defineConfig } from "@shepherdjerred/config";
import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import { z } from "zod";

const optionalUrl = () =>
  z.preprocess((val) => (val === "" ? undefined : val), z.url().optional());

const optionalNonEmpty = () =>
  z.preprocess(
    (val) => (val === "" ? undefined : val),
    z.string().min(1).optional(),
  );

export const BootstrapSchema = z.object({
  DATABASE_URL: optionalUrl(),
  ERRORS_DSN: optionalUrl(),
  SIMPLEFIN_ACCESS_URL: optionalUrl(),
  /** A SnapTrade Personal key needs no user ID or user secret. */
  SNAPTRADE_CLIENT_ID: optionalNonEmpty(),
  SNAPTRADE_CONSUMER_KEY: optionalNonEmpty(),
  WALLETFEED_HMAC_SECRET: optionalNonEmpty(),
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

export function createBehaviorConfig() {
  return defineConfig({
    definition: {
      telemetryEnabled: {
        schema: z.boolean(),
        sources: ["default"],
        default: true,
      },
    },
    sources: {},
  });
}
