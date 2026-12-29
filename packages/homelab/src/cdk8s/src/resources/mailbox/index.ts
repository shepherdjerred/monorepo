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

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: run `toolkit service activate mailbox`.
 */
export const MAILBOX_ACTIVE = false;

export const MAILBOX_ENDPOINT = defineEndpoint({
  namespace: "mailbox",
  app: "mailbox",
  port: 7496,
  portName: "http",
});

export function createMailboxDeployment(chart: Chart) {
  return createPreparedPrismaWebService(chart, {
    app: "mailbox",
    endpoint: MAILBOX_ENDPOINT,
    bugsinkDsn: `http://b20183a8e58abf7a14cb0e3076140af5@${ERRORS_INGEST_ENDPOINT.host}:${String(ERRORS_INGEST_ENDPOINT.port)}/53`,
    extraEnv: {
      ...flagsEnv({ deployment: "mailbox/prod" }),
      ...telemetryEnv({ serviceName: "mailbox" }),
    },
    extraEgress: [flagsEgress(), otlpEgress()],
  });
}
