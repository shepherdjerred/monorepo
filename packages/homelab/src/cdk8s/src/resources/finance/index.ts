import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import {
  defineEndpoint,
  ERRORS_INGEST_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { createPreparedPrismaWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/prepared-prisma-web-service.ts";
import {
  flagsEnv,
  telemetryEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  externalHttpsEgressRule,
  flagsEgress,
  llmGatewayEgress,
  nsPeer,
  otlpEgress,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { llmDedicatedKeyEnvVars } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { MAILBOX_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/resources/mailbox/index.ts";
import { tailnetService } from "homelab/src/platform-model.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: run `toolkit service activate finance`.
 */
export const FINANCE_ACTIVE = true;

export const FINANCE_ENDPOINT = defineEndpoint({
  namespace: "finance",
  app: "finance",
  port: 7495,
  portName: "http",
});

export function createFinanceDeployment(chart: Chart) {
  const credentialsItem = onePasswordSecret(
    chart,
    "finance-credentials",
    "Finances-Automation",
    { name: "finance-credentials" },
  );
  const credentialsSecret = Secret.fromSecretName(
    chart,
    "finance-credentials-secret",
    credentialsItem.name,
  );

  return createPreparedPrismaWebService(chart, {
    app: "finance",
    endpoint: FINANCE_ENDPOINT,
    bugsinkDsn: `http://2f6bd6d26711f15124ab37287f741184@${ERRORS_INGEST_ENDPOINT.host}:${String(ERRORS_INGEST_ENDPOINT.port)}/52`,
    tailscaleHost: tailnetService("finance"),
    extraEnv: {
      ...flagsEnv({ deployment: "finance/prod" }),
      ...telemetryEnv({ serviceName: "finance" }),
      ...llmDedicatedKeyEnvVars(chart, "finance"),
      WALLETFEED_HMAC_SECRET: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "WALLETFEED_HMAC_SECRET",
      }),
      FINANCE_INTERNAL_TOKEN: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "FINANCE_INTERNAL_TOKEN",
      }),
      SIMPLEFIN_ACCESS_URL: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "SIMPLEFIN_ACCESS_URL",
      }),
      SNAPTRADE_CLIENT_ID: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "SNAPTRADE_CLIENT_ID",
      }),
      SNAPTRADE_CONSUMER_KEY: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "SNAPTRADE_CONSUMER_KEY",
      }),
    },
    extraEgress: [
      flagsEgress(),
      otlpEgress(),
      llmGatewayEgress(),
      externalHttpsEgressRule(),
      { to: [MAILBOX_ENDPOINT.peer()], ports: [MAILBOX_ENDPOINT.tcp()] },
    ],
    extraIngressPeers: [
      {
        ...nsPeer("temporal"),
        // `monarch-worker` is the finance worker's previous name. Both are
        // admitted so this chart and Temporal's can roll out in either order.
        podSelector: {
          matchExpressions: [
            {
              key: "component",
              operator: "In",
              values: ["finance-worker", "monarch-worker"],
            },
          ],
        },
      },
    ],
  });
}
