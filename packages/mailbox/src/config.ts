import { defineConfig } from "@shepherdjerred/config";
import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import { z } from "zod";

function blankToUndefined<T extends z.ZodType>(schema: T) {
  return z.preprocess(
    (raw) => (raw === "" ? undefined : raw),
    schema.optional(),
  );
}

export const BootstrapSchema = z.object({
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(0).max(65_535).default(7496),
  ENVIRONMENT: z
    .enum(["production", "beta", "development", "test"])
    .default("production"),
  FLAGS_DEPLOYMENT: z.string().min(1).default("mailbox/prod"),
  DATABASE_URL: blankToUndefined(z.url()),
  FEATURE_FLAGS_MODE: blankToUndefined(FeatureFlagModeSchema),
  ERRORS_DSN: blankToUndefined(z.url()),
  VERSION: blankToUndefined(z.string().min(1)),
  OTEL_EXPORTER_OTLP_ENDPOINT: blankToUndefined(z.url()),
  S3_ENDPOINT: blankToUndefined(z.url()),
  S3_BUCKET: blankToUndefined(z.string().min(1)),
  S3_ACCESS_KEY_ID: blankToUndefined(z.string().min(1)),
  S3_SECRET_ACCESS_KEY: blankToUndefined(z.string().min(1)),
  AWS_ACCESS_KEY_ID: blankToUndefined(z.string().min(1)),
  AWS_SECRET_ACCESS_KEY: blankToUndefined(z.string().min(1)),
  S3_REGION: blankToUndefined(z.string().min(1)),
  AWS_REGION: blankToUndefined(z.string().min(1)),
});
export type Bootstrap = z.infer<typeof BootstrapSchema>;

export function loadBootstrap(
  source: Readonly<Record<string, string | undefined>> = Bun.env,
): Bootstrap {
  return BootstrapSchema.parse(source);
}

export const createBehaviorConfig = () =>
  defineConfig({
    sources: {},
    definition: {
      telemetryEnabled: {
        default: true,
        schema: z.boolean(),
        sources: ["default"],
      },
    },
  });
