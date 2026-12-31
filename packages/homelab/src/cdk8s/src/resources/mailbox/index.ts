import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import {
  defineEndpoint,
  ERRORS_INGEST_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { createPreparedPrismaWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/prepared-prisma-web-service.ts";
import {
  flagsEnv,
  seaweedfsS3,
  telemetryEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  externalHttpsEgressRule,
  flagsEgress,
  nsPeer,
  otlpEgress,
  publicAddressPeer,
  seaweedfsEgress,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { tailnetService } from "homelab/src/platform-model.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: run `toolkit service activate mailbox`.
 */
export const MAILBOX_ACTIVE = true;

export const MAILBOX_ENDPOINT = defineEndpoint({
  namespace: "mailbox",
  app: "mailbox",
  port: 7496,
  portName: "http",
});

export function createMailboxDeployment(chart: Chart) {
  const credentialsItem = onePasswordSecret(
    chart,
    "mailbox-credentials",
    "Mailbox-Automation",
    { name: "mailbox-credentials" },
  );
  const credentialsSecret = Secret.fromSecretName(
    chart,
    "mailbox-credentials-secret",
    credentialsItem.name,
  );
  const s3Item = seaweedfsS3.item(
    chart,
    "mailbox-s3-1p",
    "mailbox-s3-credentials",
  );
  const s3Secret = Secret.fromSecretName(
    chart,
    "mailbox-s3-secret",
    s3Item.name,
  );

  return createPreparedPrismaWebService(chart, {
    app: "mailbox",
    endpoint: MAILBOX_ENDPOINT,
    bugsinkDsn: `http://b20183a8e58abf7a14cb0e3076140af5@${ERRORS_INGEST_ENDPOINT.host}:${String(ERRORS_INGEST_ENDPOINT.port)}/53`,
    tailscaleHost: tailnetService("mailbox"),
    extraEnv: {
      ...flagsEnv({ deployment: "mailbox/prod" }),
      ...telemetryEnv({ serviceName: "mailbox" }),
      S3_ENDPOINT: EnvValue.fromValue(seaweedfsS3.endpoint),
      S3_REGION: EnvValue.fromValue(seaweedfsS3.region),
      ...seaweedfsS3.bucketEnv("S3_BUCKET", "mailbox"),
      ...seaweedfsS3.credentialsEnv(s3Secret),
      MAILBOX_FINANCE_TOKEN: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "MAILBOX_FINANCE_TOKEN",
      }),
      MAILBOX_ANTISPAM_TOKEN: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "MAILBOX_ANTISPAM_TOKEN",
      }),
      FASTMAIL_EMAIL: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "FASTMAIL_EMAIL",
      }),
      FASTMAIL_APP_PASSWORD: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "FASTMAIL_APP_PASSWORD",
      }),
      GMAIL_EMAIL: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "GMAIL_EMAIL",
      }),
      GMAIL_APP_PASSWORD: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "GMAIL_APP_PASSWORD",
      }),
      MS_GRAPH_CLIENT_ID: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "MS_GRAPH_CLIENT_ID",
      }),
      LIVE_EMAIL: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "LIVE_EMAIL",
      }),
      LIVE_REFRESH_TOKEN: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "LIVE_REFRESH_TOKEN",
      }),
      OUTLOOK_EMAIL: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "OUTLOOK_EMAIL",
      }),
      OUTLOOK_REFRESH_TOKEN: EnvValue.fromSecretValue({
        secret: credentialsSecret,
        key: "OUTLOOK_REFRESH_TOKEN",
      }),
    },
    extraEgress: [
      flagsEgress(),
      otlpEgress(),
      seaweedfsEgress(),
      externalHttpsEgressRule(),
      { to: [publicAddressPeer()], ports: [tcp(993)] },
    ],
    extraIngressPeers: [
      {
        ...nsPeer("finance"),
        podSelector: { matchLabels: { app: "finance" } },
      },
      {
        ...nsPeer("antispam"),
        podSelector: { matchLabels: { app: "antispam" } },
      },
      {
        ...nsPeer("temporal"),
        podSelector: { matchLabels: { component: "finance-worker" } },
      },
    ],
  });
}
