import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, EnvValue, Secret } from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { telemetryEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FINANCE_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/resources/finance/index.ts";
import { MAILBOX_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/resources/mailbox/index.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { createTemporalDomainWorker } from "./domain-worker.ts";

export type CreateTemporalFinanceWorkerProps = {
  serverServiceName: string;
};

export function createTemporalFinanceWorker(
  chart: Chart,
  props: CreateTemporalFinanceWorkerProps,
) {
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
  });

  deployment.metadata.addAnnotation(
    "operator.1password.io/auto-restart",
    "true",
  );

  // The finance worker serves the finance task queue, calling Finance internal
  // sync/enrichment endpoints and Mailbox's read-only event stream.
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
