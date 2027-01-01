import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import { createLogger } from "@shepherdjerred/otel-ts/logger";
import { z } from "zod";

const logger = createLogger({ service: "mailbox", module: "config" });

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

export function readMailboxEnv(): Readonly<Record<string, string | undefined>> {
  return Bun.env;
}

export type MailboxBehaviorConfig = {
  readonly telemetryEnabled: () => Promise<boolean>;
  readonly syncEnabled: () => Promise<boolean>;
};

export function createBehaviorConfig(useFlags = false): MailboxBehaviorConfig {
  const cfg = defineConfig({
    definition: {
      telemetryEnabled: {
        default: true,
        schema: z.boolean(),
        sources: ["default"],
      },
      syncEnabled: {
        default: false,
        schema: z.boolean(),
        sources: ["flag", "default"],
        names: { flag: "mailbox-sync-enabled" },
      },
    },
    sources: useFlags
      ? {
          flag: createFlagConfigSource({
            targetingKey: "mailbox-poller",
            kinds: {
              syncEnabled: "boolean",
            },
          }),
        }
      : {},
    hooks: {
      onSourceError: (key, source) => {
        logger.warn("mailbox_config_source_error", { key, source });
      },
    },
  });

  return {
    telemetryEnabled: () => cfg.value("telemetryEnabled"),
    syncEnabled: () => cfg.value("syncEnabled"),
  };
}
