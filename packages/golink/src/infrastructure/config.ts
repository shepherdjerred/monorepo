import { defineConfig } from "@shepherdjerred/config";
import { createLogger } from "@shepherdjerred/otel-ts/logger";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod";
import { UpsertManualLinkInputSchema } from "#shared/contract.ts";

const logger = createLogger({ service: "golink", module: "config" });

function emptyStringToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

const optionalEnv = <S extends z.ZodType>(schema: S) =>
  z.preprocess(emptyStringToUndefined, schema.optional());

export const SeedEntrySchema = z.object({
  short: UpsertManualLinkInputSchema.shape.short,
  targetUrl: UpsertManualLinkInputSchema.shape.targetUrl,
  createdBy: z.string().default("seed"),
});
export type SeedEntry = z.infer<typeof SeedEntrySchema>;

const SeedEntryListSchema = z.array(SeedEntrySchema);

export const BootstrapSchema = z.object({
  DATABASE_URL: z.url(),
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(0).max(65_535).default(7352),
  TAILNET_DOMAIN: z.string().min(1).default("tailnet-1a49.ts.net"),
  GOLINK_CLIENT_ROOT: optionalEnv(z.string().min(1)),
  GOLINK_PLATFORM_MODEL_PATH: optionalEnv(z.string().min(1)),
  GOLINK_SEED_JSON: optionalEnv(
    z.string().transform((value, context) => {
      try {
        const parsed: unknown = JSON.parse(value);
        return SeedEntryListSchema.parse(parsed);
      } catch {
        context.addIssue({
          code: "custom",
          message:
            "GOLINK_SEED_JSON must be a valid JSON array of { short, targetUrl, createdBy? }",
        });
        return z.NEVER;
      }
    }),
  ),
  FEATURE_FLAGS_MODE: optionalEnv(FeatureFlagModeSchema),
  ERRORS_DSN: optionalEnv(z.url()),
  VERSION: optionalEnv(z.string().min(1)),
  OTEL_EXPORTER_OTLP_ENDPOINT: optionalEnv(z.url()),
  ENVIRONMENT: z
    .enum(["production", "beta", "development", "test"])
    .default("production"),
});
export type Bootstrap = z.infer<typeof BootstrapSchema>;

export function behaviorConfig(stage: string, disabled = false) {
  const flagEnvironment =
    stage === "production" || stage === "prod" ? "prod" : "beta";

  return defineConfig({
    definition: {
      dynamicAliasesEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(
          "golink-dynamic-aliases-enabled",
          flagEnvironment,
        ),
        names: { flag: "golink-dynamic-aliases-enabled" },
      },
      writesEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(
          "golink-writes-enabled",
          flagEnvironment,
        ),
        names: { flag: "golink-writes-enabled" },
      },
      telemetryEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(
          "golink-telemetry-enabled",
          flagEnvironment,
        ),
        names: { flag: "golink-telemetry-enabled" },
      },
    },
    sources: disabled
      ? {}
      : {
          flag: createFlagConfigSource({
            targetingKey: "golink",
            attributes: { stage },
            kinds: {
              dynamicAliasesEnabled: "boolean",
              writesEnabled: "boolean",
              telemetryEnabled: "boolean",
            },
          }),
        },
    hooks: {
      onSourceError: (key, source, message) => {
        logger.warn("golink_config_source_error", {
          key,
          source,
          error: message,
        });
      },
    },
  });
}
