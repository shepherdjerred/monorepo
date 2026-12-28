import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import { z } from "zod";
import { LLM_GATEWAY_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { llmGatewayToken } from "@shepherdjerred/homelab/cdk8s/src/misc/llm/gateway-tokens.ts";
import { telemetryEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import googleBillingExportBootstrap from "./google-billing-export-bootstrap.json" with { type: "json" };

function googleBillingExportEnv(chart: Chart): Record<string, EnvValue> {
  const { connection } = z
    .strictObject({
      connection: z
        .strictObject({
          table: z.string().regex(/^[a-z][a-z0-9-]{4,29}\.\w+\.\w+$/u),
          geminiProject: z.string().regex(/^[a-z][a-z0-9-]{4,29}$/u),
        })
        .nullable(),
    })
    .parse(googleBillingExportBootstrap);
  if (connection === null) return {};
  const item = onePasswordSecret(
    chart,
    "temporal-google-billing-export-reader-1p",
    "llm-google-billing-export-reader",
  );
  const secret = Secret.fromSecretName(
    chart,
    "temporal-google-billing-export-reader-secret",
    item.name,
  );
  return {
    GOOGLE_LLM_BILLING_EXPORT_TABLE: EnvValue.fromValue(connection.table),
    GOOGLE_LLM_BILLING_PROJECT: EnvValue.fromValue(connection.geminiProject),
    GOOGLE_LLM_BILLING_SERVICE_ACCOUNT_JSON: EnvValue.fromSecretValue({
      secret,
      key: "GOOGLE_LLM_BILLING_SERVICE_ACCOUNT_JSON",
    }),
  };
}

export function billingLedgerEnv(chart: Chart): Record<string, EnvValue> {
  return {
    ...telemetryEnv({ serviceName: "temporal-billing-worker" }),
    ...googleBillingExportEnv(chart),
    LLM_GATEWAY_URL: EnvValue.fromValue(LLM_GATEWAY_ENDPOINT.url),
    LLM_GATEWAY_BILLING_INGEST_TOKEN: llmGatewayToken(
      chart,
      "temporal-llm-gateway-billing-ingest",
      "LLM_GATEWAY_BILLING_INGEST_TOKEN",
    ),
  };
}
