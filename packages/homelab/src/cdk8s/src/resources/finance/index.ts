import type { Chart } from "cdk8s";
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
  flagsEgress,
  otlpEgress,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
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
  return createPreparedPrismaWebService(chart, {
    app: "finance",
    endpoint: FINANCE_ENDPOINT,
    bugsinkDsn: `http://2f6bd6d26711f15124ab37287f741184@${ERRORS_INGEST_ENDPOINT.host}:${String(ERRORS_INGEST_ENDPOINT.port)}/52`,
    tailscaleHost: tailnetService("finance"),
    extraEnv: {
      ...flagsEnv({ deployment: "finance/prod" }),
      ...telemetryEnv({ serviceName: "finance" }),
    },
    extraEgress: [flagsEgress(), otlpEgress()],
    extraIngressPeers: [
      { podSelector: { matchLabels: { app: "finance-collector" } } },
    ],
  });
}
