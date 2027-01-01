import { defineConfig } from "@shepherdjerred/config";
import { createLogger } from "@shepherdjerred/otel-ts/logger";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import { managedBooleanDefault } from "@shepherdjerred/feature-flags/managed-flag-inventory.ts";
import { z } from "zod";

const logger = createLogger({ service: "tracker", module: "config" });

const optionalNonEmpty = <S extends z.ZodType>(schema: S) =>
  z.preprocess(
    (value) => (value === "" ? undefined : value),
    schema.optional(),
  );

export const BootstrapSchema = z.object({
  DATABASE_URL: z.url(),
  HOST: z.string().default("0.0.0.0"),
  PORT: z.coerce.number().int().min(1).max(65_535).default(7351),
  S3_ENDPOINT: z.url(),
  S3_BUCKET: z.string().min(1).default("tracker-attachments"),
  S3_REGION: z.string().min(1).default("us-east-1"),
  AWS_ACCESS_KEY_ID: z.string().min(1),
  AWS_SECRET_ACCESS_KEY: z.string().min(1),
  ERRORS_DSN: optionalNonEmpty(z.url()),
  VERSION: z.string().min(1).optional(),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
  AGENTS_API_URL: optionalNonEmpty(z.url()),
  AGENTS_SERVICE_TOKEN: optionalNonEmpty(z.string().min(1)),
  TRACKER_PUBLIC_ORIGIN: optionalNonEmpty(z.url()),
  TRACKER_SUPPORT_ISSUES_TOKEN: optionalNonEmpty(z.string().min(32)),
  INCIDENTS_API_URL: optionalNonEmpty(z.url()),
  ENVIRONMENT: z
    .enum(["production", "beta", "development", "test"])
    .default("production"),
});
export type Bootstrap = z.infer<typeof BootstrapSchema>;

export function behaviorConfig(stage: string) {
  return defineConfig({
    definition: {
      forumEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: true,
        names: { flag: "tracker-forum-enabled" },
      },
      telemetryEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: managedBooleanDefault(
          "tracker-telemetry-enabled",
          stage === "production" || stage === "prod" ? "prod" : "beta",
        ),
        names: { flag: "tracker-telemetry-enabled" },
      },
      liveUpdatesEnabled: {
        schema: z.boolean(),
        sources: ["flag", "default"],
        default: true,
        names: { flag: "tracker-live-updates-enabled" },
      },
      attachmentMaxBytes: {
        schema: flagValueSchema("tracker-attachment-max-bytes"),
        sources: ["flag", "default"],
        default: 25 * 1024 * 1024,
        names: { flag: "tracker-attachment-max-bytes" },
      },
    },
    sources: {
      flag: createFlagConfigSource({
        targetingKey: "tracker",
        attributes: { stage },
        kinds: {
          forumEnabled: "boolean",
          telemetryEnabled: "boolean",
          liveUpdatesEnabled: "boolean",
          attachmentMaxBytes: flagValueKind("tracker-attachment-max-bytes"),
        },
      }),
    },
    hooks: {
      onSourceError: (key, source, message) => {
        logger.warn("config_source_error", {
          key,
          source,
          error: message,
        });
      },
    },
  });
}
