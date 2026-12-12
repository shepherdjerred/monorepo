import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { Size, type Chart } from "cdk8s";
import { Cpu, EnvValue, Secret } from "cdk8s-plus-31";
import { OnePasswordItem } from "@shepherdjerred/homelab/cdk8s/generated/imports/onepassword.com.ts";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { vaultItemPath } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  dnsEgressRule,
  kubernetesApiEgressRule,
  tcp,
  flagsEgress,
  prometheusIngressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { createTemporalDomainWorker } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/domain-worker.ts";
import { createDeliveryJobs } from "./jobs.ts";
import {
  temporalTelemetryEnvironment,
  temporalTelemetryEgressRules,
} from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import {
  DELIVERY_ENDPOINT,
  ERRORS_INGEST_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
const ports = (...numbers: number[]) => numbers.map((port) => tcp(port));

/** No ordinary worker queue or worker Job capability shares this provider-bearing account. */
export function createDeliveryPlatformWorker(
  chart: Chart,
  items: {
    executorItemId: string;
    registryItemId: string;
    argocdItemId: string;
  },
  serverServiceName: string,
) {
  const account = createDeliveryJobs(
    chart,
    "platform",
    items.registryItemId,
    items.argocdItemId,
  );
  const item = new OnePasswordItem(chart, "delivery-platform-executor", {
    spec: { itemPath: vaultItemPath(items.executorItemId) },
  });
  const secret = Secret.fromSecretName(
    chart,
    "delivery-platform-executor-secret",
    item.name,
  );
  const deployment = createTemporalDomainWorker(chart, {
    name: "temporal-delivery-platform-worker",
    deploymentName: "temporal-delivery-platform-worker",
    component: "delivery-platform-worker",
    serviceAccount: account,
    automountServiceAccountToken: true,
    cpuRequest: Cpu.millis(100),
    cpuLimit: Cpu.millis(1000),
    memoryRequest: Size.mebibytes(256),
    memoryLimit: Size.gibibytes(1),
    envVariables: {
      ...temporalTelemetryEnvironment("temporal-delivery-platform-worker"),
      NODE_EXTRA_CA_CERTS: EnvValue.fromValue(
        "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
      ),
      ...temporalAddressEnv(serverServiceName),
      TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("delivery-platform"),
      ...temporalMetricsAddressEnv(),
      ENVIRONMENT: EnvValue.fromValue("production"),
      BUGSINK_DSN: EnvValue.fromValue(
        `http://5631d27e8c23446cb988ff1c653fdb1c@${ERRORS_INGEST_ENDPOINT.host}:${String(ERRORS_INGEST_ENDPOINT.port)}/12`,
      ),
      DELIVERY_API_URL: EnvValue.fromValue(DELIVERY_ENDPOINT.url),
      DELIVERY_EXECUTOR_TOKEN: EnvValue.fromSecretValue({
        secret,
        key: "DELIVERY_EXECUTOR_TOKEN",
      }),
    },
  });
  new KubeNetworkPolicy(chart, "delivery-platform-worker-network", {
    spec: {
      podSelector: { matchLabels: { component: "delivery-platform-worker" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9464, 9465])],
      egress: [
        dnsEgressRule(),
        {
          to: [ERRORS_INGEST_ENDPOINT.peer()],
          ports: [ERRORS_INGEST_ENDPOINT.tcp()],
        },
        ...temporalTelemetryEgressRules(),
        { ports: ports(443) },
        kubernetesApiEgressRule(),
        {
          to: [{ podSelector: { matchLabels: { app: "temporal-server" } } }],
          ports: ports(7233),
        },
        {
          to: [DELIVERY_ENDPOINT.namespacePeer()],
          ports: [DELIVERY_ENDPOINT.tcp()],
        },
        flagsEgress(),
      ],
    },
  });
  return deployment;
}
