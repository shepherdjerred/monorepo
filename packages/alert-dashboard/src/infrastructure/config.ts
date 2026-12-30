import { resolveTemporalErrorsDsn } from "@shepherdjerred/bugsink-config/server";
import { MailboxAddressSchema } from "@shepherdjerred/ops-model/email/mailbox.ts";
import {
  MergeProducerSchema,
  mergeProducerTokenName,
} from "@shepherdjerred/ops-model/merge.ts";
import { z } from "zod";

const BooleanTextSchema = z
  .enum(["true", "false"])
  .transform((value) => value === "true");

const EnvironmentSchema = z
  .object({
    AGENTS_INTERNAL_URL: z.httpUrl().optional(),
    AGENTS_HUB_TOKEN: z.string().min(32).optional(),
    AGENTS_INGRESS_IDENTITY_DIR: z.string().min(1).optional(),
    AGENTS_OPERATOR_LOGINS: z
      .string()
      .refine((value) => value.split(",").some((login) => login.trim() !== ""))
      .optional(),
    BROWSER_INTERNAL_URL: z.httpUrl().optional(),
    BROWSER_HUB_TOKEN: z.string().min(32).optional(),
    BROWSER_INGRESS_IDENTITY_DIR: z.string().min(1).optional(),
    BROWSER_OPERATOR_LOGINS: z
      .string()
      .refine((value) => value.split(",").some((login) => login.trim() !== ""))
      .optional(),
    ALERTMANAGER_URL: z.url(),
    TEMPORAL_ERRORS_DSN: z.url().optional(),
    ALERT_DASHBOARD_WEBHOOK_TOKEN: z.string().min(32),
    DATABASE_URL: z
      .string()
      .regex(/^postgres(?:ql)?:\/\//u, "must be a postgres:// URL"),
    DAILY_DIGEST_QUIET_CLEAR: BooleanTextSchema.default(true),
    EMAIL_ENABLED: BooleanTextSchema.default(false),
    GRAFANA_PROMETHEUS_DATASOURCE_UID: z.string().min(1).default("prometheus"),
    GRAFANA_LOKI_DATASOURCE_UID: z.string().min(1).default("loki"),
    GRAFANA_TEMPO_DATASOURCE_UID: z.string().min(1).default("tempo"),
    GRAFANA_API_KEY: z.string().min(1),
    GRAFANA_URL: z.url(),
    HOMEASSISTANT_TOKEN: z.string().min(1).optional(),
    HOMEASSISTANT_URL: z.url().optional(),
    PROMETHEUS_GENERATOR_HOSTS: z
      .string()
      .min(1)
      .default("prometheus.tailnet-1a49.ts.net"),
    HOST: z.string().min(1).default("0.0.0.0"),
    // Incidents keeps its own PostgreSQL database (`incidents_db`). It has no
    // default: a production Hub without it must refuse to boot, not run the
    // incidents module against nothing.
    INCIDENTS_DATABASE_URL: z
      .string()
      .regex(/^postgres(?:ql)?:\/\//u, "must be a postgres:// URL"),
    MERGE_DATABASE_URL: z
      .string()
      .regex(/^postgres(?:ql)?:\/\//u)
      .optional(),
    MERGE_WORKER_TOKEN: z.string().trim().min(32).optional(),
    mergeProducerTokens: z.partialRecord(
      MergeProducerSchema,
      z.string().trim().min(32),
    ),
    // Security keeps its own PostgreSQL database (`security_db`). It has no
    // default: a production Hub without it must refuse to boot, not run the
    // security module against nothing.
    SECURITY_DATABASE_URL: z
      .string()
      .regex(/^postgres(?:ql)?:\/\//u, "must be a postgres:// URL"),
    OPS_INGEST_TOKEN: z.string().min(32),
    SUPPORT_HUB_TOKEN: z.string().min(32).optional(),
    PROMOTION_STATUS_URL: z
      .url()
      .default("http://promotion-status.temporal.svc.cluster.local:7343"),
    PROMETHEUS_URL: z.url(),
    PORT: z.coerce.number().int().min(1).max(65_535).default(7341),
    MAIL_API_TOKEN: z.string().min(1).optional(),
    MAIL_API_URL: z.url().optional(),
    MAIL_FROM: MailboxAddressSchema.optional(),
    MAIL_TO: z.email().optional(),
    MAIL_DIGEST_FROM: MailboxAddressSchema.optional(),
    MAIL_DIGEST_TO: z.email().optional(),
    TELEMETRY_ENABLED: BooleanTextSchema.default(false),
    OTEL_EXPORTER_OTLP_ENDPOINT: z.url().optional(),
    OTEL_SERVICE_NAME: z.string().min(1).default("alert-dashboard"),
    TEMPO_URL: z.url().optional(),
    EXPERIMENTS_INTERNAL_URL: z.url().optional(),
    EXPERIMENTS_HUB_TOKEN: z.string().min(32).optional(),
    TRACKER_INTERNAL_URL: z.httpUrl().optional(),
    ERRORS_INTERNAL_URL: z.httpUrl().optional(),
    ERRORS_READ_TOKEN: z.string().min(1).optional(),
    DELIVERY_INTERNAL_URL: z.httpUrl().optional(),
    DELIVERY_READ_TOKEN: z.string().min(1).optional(),
    HUB_EXPERIMENTS_INGRESS_IDENTITY_DIR: z.string().min(1).optional(),
    HUB_EXPERIMENTS_OPERATOR_LOGINS: z.string().min(1).optional(),
    HUB_EXPERIMENTS_PUBLIC_ORIGIN: z.url().optional(),
    LLM_ARCHIVE_S3_BUCKET: z.string().min(1).optional(),
    LLM_ARCHIVE_S3_PREFIX: z.string().min(1).default("llm"),
    LLM_GATEWAY_URL: z.httpUrl().optional(),
    LLM_GATEWAY_ADMIN_TOKEN: z.string().min(32).optional(),
    LLM_GATEWAY_INGRESS_IDENTITY_DIR: z.string().min(1).optional(),
    LLM_GATEWAY_OPERATOR_LOGINS: z
      .string()
      .refine((value) => value.split(",").some((login) => login.trim() !== ""))
      .optional(),
    S3_ENDPOINT: z.url().optional(),
    AWS_ACCESS_KEY_ID: z.string().min(1).optional(),
    AWS_SECRET_ACCESS_KEY: z.string().min(1).optional(),
  })
  .superRefine((value, context) => {
    const producerTokens = Object.values(value.mergeProducerTokens);
    if (
      producerTokens.length > 0 &&
      (value.MERGE_WORKER_TOKEN === undefined ||
        new Set(producerTokens).size !== producerTokens.length ||
        producerTokens.some((token) =>
          [
            value.OPS_INGEST_TOKEN,
            value.ALERT_DASHBOARD_WEBHOOK_TOKEN,
            value.MERGE_WORKER_TOKEN,
          ].includes(token),
        ))
    ) {
      context.addIssue({
        code: "custom",
        message:
          "Each Merge producer requires a separate credential and a configured worker",
        path: ["mergeProducerTokens"],
      });
    }
    if (
      (value.MERGE_DATABASE_URL === undefined) !==
      (value.MERGE_WORKER_TOKEN === undefined)
    ) {
      context.addIssue({
        code: "custom",
        message:
          "MERGE_DATABASE_URL and MERGE_WORKER_TOKEN must be configured together",
        path: ["MERGE_DATABASE_URL"],
      });
    }
    if (
      value.MERGE_WORKER_TOKEN !== undefined &&
      [value.OPS_INGEST_TOKEN, value.ALERT_DASHBOARD_WEBHOOK_TOKEN].includes(
        value.MERGE_WORKER_TOKEN,
      )
    ) {
      context.addIssue({
        code: "custom",
        message: "Merge requires a dedicated worker credential",
        path: ["MERGE_WORKER_TOKEN"],
      });
    }
    const agentsKeys = [
      "AGENTS_INTERNAL_URL",
      "AGENTS_HUB_TOKEN",
      "AGENTS_INGRESS_IDENTITY_DIR",
      "AGENTS_OPERATOR_LOGINS",
    ] as const;

    const anyAgentsSet = agentsKeys.some((key) => value[key] !== undefined);
    if (anyAgentsSet) {
      for (const key of agentsKeys) {
        const resolved = value[key];
        if (resolved === undefined || resolved.trim() === "") {
          context.addIssue({
            code: "custom",
            message: `${key} is required when the Agents proxy is configured`,
            path: [key],
          });
        }
      }
    }
  })
  .superRefine((value, context) => {
    const anyLlmGatewaySet =
      value.LLM_GATEWAY_URL !== undefined ||
      value.LLM_GATEWAY_ADMIN_TOKEN !== undefined ||
      value.LLM_GATEWAY_INGRESS_IDENTITY_DIR !== undefined ||
      value.LLM_GATEWAY_OPERATOR_LOGINS !== undefined;
    if (!anyLlmGatewaySet) return;

    const requiredPairs = [
      ["LLM_GATEWAY_URL", value.LLM_GATEWAY_URL],
      ["LLM_GATEWAY_ADMIN_TOKEN", value.LLM_GATEWAY_ADMIN_TOKEN],
      [
        "LLM_GATEWAY_INGRESS_IDENTITY_DIR",
        value.LLM_GATEWAY_INGRESS_IDENTITY_DIR ??
          value.AGENTS_INGRESS_IDENTITY_DIR,
      ],
    ] as const;
    for (const [key, resolved] of requiredPairs) {
      if (resolved === undefined || resolved.trim() === "") {
        context.addIssue({
          code: "custom",
          message: `${key} is required when the LLM Gateway proxy is configured`,
          path: [key],
        });
      }
    }
    const operatorLogins =
      value.LLM_GATEWAY_OPERATOR_LOGINS ?? value.AGENTS_OPERATOR_LOGINS;
    if (
      operatorLogins === undefined ||
      !operatorLogins.split(",").some((login) => login.trim() !== "")
    ) {
      context.addIssue({
        code: "custom",
        message:
          "LLM_GATEWAY_OPERATOR_LOGINS is required when the LLM Gateway proxy is configured",
        path: ["LLM_GATEWAY_OPERATOR_LOGINS"],
      });
    }
  })
  .superRefine((value, context) => {
    const anyBrowserSet =
      value.BROWSER_INTERNAL_URL !== undefined ||
      value.BROWSER_HUB_TOKEN !== undefined ||
      value.BROWSER_INGRESS_IDENTITY_DIR !== undefined ||
      value.BROWSER_OPERATOR_LOGINS !== undefined;
    if (!anyBrowserSet) return;

    const requiredPairs = [
      ["BROWSER_INTERNAL_URL", value.BROWSER_INTERNAL_URL],
      ["BROWSER_HUB_TOKEN", value.BROWSER_HUB_TOKEN],
      [
        "BROWSER_INGRESS_IDENTITY_DIR",
        value.BROWSER_INGRESS_IDENTITY_DIR ?? value.AGENTS_INGRESS_IDENTITY_DIR,
      ],
    ] as const;
    for (const [key, resolved] of requiredPairs) {
      if (resolved === undefined || resolved.trim() === "") {
        context.addIssue({
          code: "custom",
          message: `${key} is required when the Browser proxy is configured`,
          path: [key],
        });
      }
    }
    const operatorLogins =
      value.BROWSER_OPERATOR_LOGINS ?? value.AGENTS_OPERATOR_LOGINS;
    if (
      operatorLogins === undefined ||
      !operatorLogins.split(",").some((login) => login.trim() !== "")
    ) {
      context.addIssue({
        code: "custom",
        message:
          "BROWSER_OPERATOR_LOGINS is required when the Browser proxy is configured",
        path: ["BROWSER_OPERATOR_LOGINS"],
      });
    }
  })
  .superRefine((value, context) => {
    if (
      value.TELEMETRY_ENABLED &&
      value.OTEL_EXPORTER_OTLP_ENDPOINT === undefined
    ) {
      context.addIssue({
        code: "custom",
        message:
          "OTEL_EXPORTER_OTLP_ENDPOINT is required when TELEMETRY_ENABLED=true",
        path: ["OTEL_EXPORTER_OTLP_ENDPOINT"],
      });
    }
    const archiveKeys = [
      "LLM_ARCHIVE_S3_BUCKET",
      "S3_ENDPOINT",
      "AWS_ACCESS_KEY_ID",
      "AWS_SECRET_ACCESS_KEY",
    ] as const;
    const anyArchiveSet = archiveKeys.some((key) => value[key] !== undefined);
    if (anyArchiveSet) {
      for (const key of archiveKeys) {
        if (value[key] === undefined) {
          context.addIssue({
            code: "custom",
            message: `${key} is required when any LLM archive S3 setting is provided`,
            path: [key],
          });
        }
      }
    }
    if (!value.EMAIL_ENABLED) return;
    for (const key of [
      "MAIL_API_TOKEN",
      "MAIL_API_URL",
      "MAIL_FROM",
      "MAIL_TO",
    ] as const) {
      if (value[key] === undefined) {
        context.addIssue({
          code: "custom",
          message: `${key} is required when EMAIL_ENABLED=true`,
          path: [key],
        });
      }
    }
  })
  .transform((value) => ({
    ...value,
    MAIL_DIGEST_FROM: value.MAIL_DIGEST_FROM ?? value.MAIL_FROM,
    MAIL_DIGEST_TO: value.MAIL_DIGEST_TO ?? value.MAIL_TO,
  }));

export type AlertDashboardConfig = z.infer<typeof EnvironmentSchema>;

export function readConfig(
  environment: Record<string, string | undefined>,
): AlertDashboardConfig {
  const mergeProducerTokens = Object.fromEntries(
    MergeProducerSchema.options.flatMap((producer) => {
      const value = environment[mergeProducerTokenName(producer)];
      return value === undefined ? [] : [[producer, value]];
    }),
  );
  return EnvironmentSchema.parse({
    ...environment,
    TEMPORAL_ERRORS_DSN: resolveTemporalErrorsDsn(environment),
    mergeProducerTokens,
  });
}
