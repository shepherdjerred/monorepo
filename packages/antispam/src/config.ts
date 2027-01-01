import { defineConfig } from "@shepherdjerred/config";
import { createLogger } from "@shepherdjerred/otel-ts/logger";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import { FeatureFlagModeSchema } from "@shepherdjerred/feature-flags/config/schema.ts";
import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import { z } from "zod";
import {
  DEFAULT_TIER1_MODEL,
  DEFAULT_TIER2_MODEL,
} from "./engine/stage2-classifier.ts";
import type { PipelineRuntimeFlags } from "./engine/types.ts";

const logger = createLogger({ service: "antispam", module: "config" });

function emptyStringToUndefined(value: unknown): unknown {
  return value === "" ? undefined : value;
}

export const DEFAULT_MAILBOX_URL =
  "http://mailbox.mailbox.svc.cluster.local:7496";
export const DEFAULT_LLM_GATEWAY_URL =
  "http://llm-gateway.llm-gateway.svc.cluster.local:7480";
export const DEFAULT_CONFIDENCE_THRESHOLD = 0.85;

export const BootstrapSchema = z.object({
  HOST: z.string().min(1).default("0.0.0.0"),
  PORT: z.coerce.number().int().min(0).max(65_535).default(7470),
  ENVIRONMENT: z
    .enum(["production", "beta", "development", "test"])
    .default("production"),
  DATABASE_URL: z.preprocess(emptyStringToUndefined, z.url().optional()),
  MAILBOX_URL: z.preprocess(
    emptyStringToUndefined,
    z.url().default(DEFAULT_MAILBOX_URL),
  ),
  MAILBOX_TOKEN: z.preprocess(
    emptyStringToUndefined,
    z.string().min(1).optional(),
  ),
  LLM_GATEWAY_URL: z.preprocess(
    emptyStringToUndefined,
    z.url().default(DEFAULT_LLM_GATEWAY_URL),
  ),
  LLM_GATEWAY_API_KEY: z.preprocess(
    emptyStringToUndefined,
    z.string().min(1).optional(),
  ),
  MAIL_API_URL: z.preprocess(emptyStringToUndefined, z.url().optional()),
  MAIL_API_TOKEN: z.preprocess(
    emptyStringToUndefined,
    z.string().min(1).optional(),
  ),
  SPAMCOP_SUBMIT_ADDRESS: z.preprocess(
    emptyStringToUndefined,
    z.string().min(1).optional(),
  ),
  ABUSEIPDB_API_KEY: z.preprocess(
    emptyStringToUndefined,
    z.string().min(1).optional(),
  ),
  FEATURE_FLAGS_MODE: z.preprocess(
    emptyStringToUndefined,
    FeatureFlagModeSchema.optional(),
  ),
  FLAGS_DEPLOYMENT: z.string().min(1).default("antispam/prod"),
  ERRORS_DSN: z.preprocess(emptyStringToUndefined, z.url().optional()),
  VERSION: z.preprocess(emptyStringToUndefined, z.string().min(1).optional()),
  OTEL_EXPORTER_OTLP_ENDPOINT: z.preprocess(
    emptyStringToUndefined,
    z.url().optional(),
  ),
});
export type Bootstrap = z.infer<typeof BootstrapSchema>;

export function loadBootstrap(
  env: Readonly<Record<string, string | undefined>> = Bun.env,
): Bootstrap {
  return BootstrapSchema.parse(env);
}

export type AntispamBehaviorConfig = {
  readonly telemetryEnabled: () => Promise<boolean>;
  readonly mode: () => Promise<"shadow" | "active">;
  readonly tier1Model: () => Promise<string>;
  readonly tier2Model: () => Promise<string>;
  readonly confidenceThreshold: () => Promise<number>;
  readonly pipelineFlags: () => Promise<PipelineRuntimeFlags>;
};

export function createBehaviorConfig(useFlags = false): AntispamBehaviorConfig {
  const cfg = defineConfig({
    definition: {
      telemetryEnabled: {
        schema: z.boolean(),
        sources: ["default"],
        default: true,
      },
      mode: {
        schema: flagValueSchema("antispam-mode"),
        sources: ["flag", "default"],
        default: "shadow",
        names: { flag: "antispam-mode" },
      },
      tier1Model: {
        schema: flagValueSchema("antispam-tier1-model"),
        sources: ["flag", "default"],
        default: DEFAULT_TIER1_MODEL,
        names: { flag: "antispam-tier1-model" },
      },
      tier2Model: {
        schema: flagValueSchema("antispam-tier2-model"),
        sources: ["flag", "default"],
        default: DEFAULT_TIER2_MODEL,
        names: { flag: "antispam-tier2-model" },
      },
      confidenceThreshold: {
        schema: flagValueSchema("antispam-confidence-threshold"),
        sources: ["flag", "default"],
        default: DEFAULT_CONFIDENCE_THRESHOLD,
        names: { flag: "antispam-confidence-threshold" },
      },
    },
    sources: useFlags
      ? {
          flag: createFlagConfigSource({
            targetingKey: "antispam",
            kinds: {
              mode: flagValueKind("antispam-mode"),
              tier1Model: flagValueKind("antispam-tier1-model"),
              tier2Model: flagValueKind("antispam-tier2-model"),
              confidenceThreshold: flagValueKind(
                "antispam-confidence-threshold",
              ),
            },
          }),
        }
      : {},
    hooks: {
      onSourceError: (key, source) => {
        logger.warn("antispam_config_source_error", { key, source });
      },
    },
  });

  const mode = () => cfg.value("mode");
  const tier1Model = () => cfg.value("tier1Model");
  const tier2Model = () => cfg.value("tier2Model");
  const confidenceThreshold = () => cfg.value("confidenceThreshold");

  return {
    telemetryEnabled: () => cfg.value("telemetryEnabled"),
    mode,
    tier1Model,
    tier2Model,
    confidenceThreshold,
    pipelineFlags: async (): Promise<PipelineRuntimeFlags> => {
      const [resolvedMode, resolvedTier1, resolvedTier2, resolvedThreshold] =
        await Promise.all([
          mode(),
          tier1Model(),
          tier2Model(),
          confidenceThreshold(),
        ]);
      return {
        mode: resolvedMode,
        tier1Model: resolvedTier1,
        tier2Model: resolvedTier2,
        confidenceThreshold: resolvedThreshold,
      };
    },
  };
}
