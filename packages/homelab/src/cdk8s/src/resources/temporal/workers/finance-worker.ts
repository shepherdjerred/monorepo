import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, EnvValue, Secret, type ISecret, Volume } from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  seaweedfsS3,
  telemetryEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FINANCE_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/resources/finance/index.ts";
import { MAILBOX_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/resources/mailbox/index.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { createTemporalDomainWorker } from "./domain-worker.ts";

export type CreateTemporalFinanceWorkerProps = {
  serverServiceName: string;
  temporalSecret: ISecret;
};

export function createTemporalFinanceWorker(
  chart: Chart,
  props: CreateTemporalFinanceWorkerProps,
) {
  const monarchSessionItem = onePasswordSecret(
    chart,
    "temporal-monarch-session-1p",
    "btzud6jj22z6ziecnjzyvpgd44",
    { name: "temporal-monarch-session" },
  );
  const monarchSessionSecret = Secret.fromSecretName(
    chart,
    "temporal-monarch-session-secret",
    monarchSessionItem.name,
  );
  const financeCredentialsItem = onePasswordSecret(
    chart,
    "temporal-finance-credentials-1p",
    "Finances-Automation",
    { name: "temporal-finance-credentials" },
  );
  const financeCredentialsSecret = Secret.fromSecretName(
    chart,
    "temporal-finance-credentials-secret",
    financeCredentialsItem.name,
  );
  const mailboxCredentialsItem = onePasswordSecret(
    chart,
    "temporal-mailbox-credentials-1p",
    "Mailbox-Automation",
    { name: "temporal-mailbox-credentials" },
  );
  const mailboxCredentialsSecret = Secret.fromSecretName(
    chart,
    "temporal-mailbox-credentials-secret",
    mailboxCredentialsItem.name,
  );
  const monarchSessionVolume = Volume.fromSecret(
    chart,
    "temporal-monarch-session-volume",
    monarchSessionSecret,
    {
      name: "monarch-session",
      items: { "session.json": { path: "session.json" } },
      defaultMode: 0o400,
    },
  );

  const deployment = createTemporalDomainWorker(chart, {
    name: "temporal-finance-worker",
    component: "finance-worker",
    featureFlagsEnabled: false,
    automountServiceAccountToken: false,
    cpuRequest: Cpu.millis(50),
    cpuLimit: Cpu.millis(500),
    memoryRequest: Size.mebibytes(128),
    memoryLimit: Size.mebibytes(512),
    envVariables: {
      ...temporalAddressEnv(props.serverServiceName),
      TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
      ...temporalMetricsAddressEnv(),
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("finance"),
      FEATURE_FLAGS_MODE: EnvValue.fromValue("disabled"),
      ENVIRONMENT: EnvValue.fromValue("production"),
      ...telemetryEnv({ serviceName: "temporal-finance-worker" }),
      S3_ENDPOINT: EnvValue.fromValue(seaweedfsS3.endpoint),
      S3_REGION: EnvValue.fromValue("us-east-1"),
      AWS_REGION: EnvValue.fromValue("us-east-1"),
      AWS_DEFAULT_REGION: EnvValue.fromValue("us-east-1"),
      S3_FORCE_PATH_STYLE: EnvValue.fromValue("true"),
      AWS_ACCESS_KEY_ID: EnvValue.fromSecretValue({
        secret: props.temporalSecret,
        key: "AWS_ACCESS_KEY_ID",
      }),
      AWS_SECRET_ACCESS_KEY: EnvValue.fromSecretValue({
        secret: props.temporalSecret,
        key: "AWS_SECRET_ACCESS_KEY",
      }),
      ...seaweedfsS3.bucketEnv("MONARCH_EXPORT_S3_BUCKET", "temporal"),
      MONARCH_SESSION_FILE: EnvValue.fromValue(
        "/run/secrets/monarch/session.json",
      ),
      FINANCE_API_URL: EnvValue.fromValue(FINANCE_ENDPOINT.url),
      MAILBOX_API_URL: EnvValue.fromValue(MAILBOX_ENDPOINT.url),
      FINANCE_INTERNAL_TOKEN: EnvValue.fromSecretValue({
        secret: financeCredentialsSecret,
        key: "FINANCE_INTERNAL_TOKEN",
      }),
      MAILBOX_READ_ONLY_TOKEN: EnvValue.fromSecretValue({
        secret: mailboxCredentialsSecret,
        key: "MAILBOX_FINANCE_TOKEN",
      }),
    },
    volumeMounts: [
      {
        path: "/run/secrets/monarch",
        volume: monarchSessionVolume,
        readOnly: true,
      },
    ],
  });

  deployment.metadata.addAnnotation(
    "operator.1password.io/auto-restart",
    "true",
  );

  // The finance worker serves the finance and monarch task queues, calling Finance
  // internal sync/enrichment endpoints and Mailbox's read-only event stream.
  // Matching ingress rules live in `resources/finance` and `resources/mailbox`.
  new KubeNetworkPolicy(chart, "temporal-finance-services-netpol", {
    metadata: { name: "temporal-finance-services-netpol" },
    spec: {
      podSelector: { matchLabels: { component: "finance-worker" } },
      policyTypes: ["Egress"],
      egress: [
        {
          to: [FINANCE_ENDPOINT.peer()],
          ports: [FINANCE_ENDPOINT.tcp()],
        },
        {
          to: [MAILBOX_ENDPOINT.peer()],
          ports: [MAILBOX_ENDPOINT.tcp()],
        },
      ],
    },
  });

  return deployment;
}
