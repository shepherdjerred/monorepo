import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { Size, type Chart } from "cdk8s";
import { Cpu, EnvValue, Secret } from "cdk8s-plus-31";
import { OnePasswordItem } from "@shepherdjerred/homelab/cdk8s/generated/imports/onepassword.com.ts";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { vaultItemPath } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  dnsEgressRule,
  externalHttpsEgressRule,
  kubernetesApiEgressRule,
  nsPeer,
  tcp,
  flagsEgress,
  prometheusIngressRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { PROMETHEUS_GATEWAY_PORT } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/observability/monitoring-auth-gateways.ts";
import { createTemporalDomainWorker } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/workers/domain-worker.ts";
import type { DeliveryExecutorActivation } from "./activation.ts";
import { createDeliveryJobs } from "./jobs.ts";
import { createDeliveryPlatformWorker } from "./platform-worker.ts";
import { createPlayersOfflineGrant } from "./players-offline-grant.ts";
import {
  temporalTelemetryEnvironment,
  temporalTelemetryEgressRules,
} from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import {
  DELIVERY_ENDPOINT,
  ERRORS_INGEST_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";

export function createDeliveryWorker(
  chart: Chart,
  activation: DeliveryExecutorActivation,
  serverServiceName: string,
) {
  if (
    (activation.platformRegistryItemId === undefined) !==
    (activation.platformArgocdItemId === undefined)
  )
    throw new Error(
      "Platform capability requires its issued dedicated ArgoCD and registry item pair",
    );
  if (
    activation.platformRegistryItemId !== undefined &&
    activation.platformArgocdItemId !== undefined
  )
    createDeliveryPlatformWorker(
      chart,
      {
        executorItemId: activation.executorItemId,
        registryItemId: activation.platformRegistryItemId,
        argocdItemId: activation.platformArgocdItemId,
      },
      serverServiceName,
    );
  const item = new OnePasswordItem(chart, "delivery-executor", {
    spec: { itemPath: vaultItemPath(activation.executorItemId) },
  });
  const secret = Secret.fromSecretName(
    chart,
    "delivery-executor-secret",
    item.name,
  );
  const argoItem = new OnePasswordItem(chart, "delivery-argocd", {
    spec: { itemPath: vaultItemPath(activation.argocdItemId) },
  });
  const argoSecret = Secret.fromSecretName(
    chart,
    "delivery-argocd-secret",
    argoItem.name,
  );
  const staticStorageEnvironment: Record<string, EnvValue> = {};
  const channelEnvironment: Record<string, EnvValue> = {};
  const registryEnvironment: Record<string, EnvValue> = {};
  // Temporary INC-54 bridge: live delivery-control-plane (f6282b32) runs stale
  // SCOPES["delivery-control-plane"] in credential-prune.ts and refuses sync
  // while these two live OnePasswordItems are obsolete. Keep only the two
  // OnePasswordItem manifests (without projecting their retired secrets into
  // the worker container env) and remove in a follow-up PR once
  // delivery-control-plane/prod rolls out this fix.
  new OnePasswordItem(chart, "trmnl-archive-reader", {
    spec: { itemPath: vaultItemPath("542onhpijguqgaukmyvbujbu74") },
  });
  new OnePasswordItem(chart, "trmnl-plugin-key", {
    spec: { itemPath: vaultItemPath("p7th6tqeel7k2sm47mrrto7oca") },
  });
  if (activation.workerRegistryItemId !== undefined) {
    const registryItem = new OnePasswordItem(
      chart,
      "delivery-runtime-registry",
      {
        type: "kubernetes.io/dockerconfigjson",
        spec: { itemPath: vaultItemPath(activation.workerRegistryItemId) },
      },
    );
    registryEnvironment["DOCKERHUB_READ_CONFIG_JSON"] =
      EnvValue.fromSecretValue({
        secret: Secret.fromSecretName(
          chart,
          "delivery-runtime-registry-secret",
          registryItem.name,
        ),
        key: ".dockerconfigjson",
      });
  }
  if (activation.staticStorageItemId !== undefined) {
    const staticItem = new OnePasswordItem(chart, "delivery-static-storage", {
      spec: { itemPath: vaultItemPath(activation.staticStorageItemId) },
    });
    const staticSecret = Secret.fromSecretName(
      chart,
      "delivery-static-storage-secret",
      staticItem.name,
    );
    for (const key of [
      "DELIVERY_SITE_ACTIVATOR_ACCESS_KEY_ID",
      "DELIVERY_SITE_ACTIVATOR_SECRET_ACCESS_KEY",
    ])
      staticStorageEnvironment[key] = EnvValue.fromSecretValue({
        secret: staticSecret,
        key,
      });
  }
  if (activation.npmChannelItemId !== undefined) {
    // npm channels publish and move dist-tags with their own token (X12).
    const npmItem = new OnePasswordItem(chart, "delivery-npm-channel", {
      spec: { itemPath: vaultItemPath(activation.npmChannelItemId) },
    });
    channelEnvironment["NPM_TOKEN"] = EnvValue.fromSecretValue({
      secret: Secret.fromSecretName(
        chart,
        "delivery-npm-channel-secret",
        npmItem.name,
      ),
      key: "NPM_TOKEN",
    });
  }
  if (activation.staticCacheItemId !== undefined) {
    const cacheItem = new OnePasswordItem(chart, "delivery-static-cache", {
      spec: { itemPath: vaultItemPath(activation.staticCacheItemId) },
    });
    const cacheSecret = Secret.fromSecretName(
      chart,
      "delivery-static-cache-secret",
      cacheItem.name,
    );
    staticStorageEnvironment["CLOUDFLARE_API_TOKEN"] = EnvValue.fromSecretValue(
      {
        secret: cacheSecret,
        key: "credential",
      },
    );
  }
  const account =
    activation.workerRegistryItemId === undefined
      ? undefined
      : createDeliveryJobs(chart, "worker", activation.workerRegistryItemId);
  if (account !== undefined) createPlayersOfflineGrant(chart, account);
  const deployment = createTemporalDomainWorker(chart, {
    name: "temporal-delivery-worker",
    deploymentName: "temporal-delivery-worker",
    component: "delivery-worker",
    cpuRequest: Cpu.millis(100),
    cpuLimit: Cpu.millis(1000),
    memoryRequest: Size.mebibytes(320),
    memoryLimit: Size.gibibytes(1),
    ...(account === undefined
      ? {}
      : { serviceAccount: account, automountServiceAccountToken: true }),
    envVariables: {
      ...temporalTelemetryEnvironment("temporal-delivery-worker"),
      ...staticStorageEnvironment,
      ...channelEnvironment,
      ...registryEnvironment,
      ...(activation.workerRegistryItemId === undefined
        ? {}
        : {
            NODE_EXTRA_CA_CERTS: EnvValue.fromValue(
              "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
            ),
          }),
      ...temporalAddressEnv(serverServiceName),
      TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("delivery"),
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
      ARGOCD_SERVER_URL: EnvValue.fromValue("https://argocd.sjer.red"),
      ARGOCD_TOKEN: EnvValue.fromSecretValue({
        secret: argoSecret,
        key: "ARGOCD_TOKEN",
      }),
    },
  });
  new KubeNetworkPolicy(chart, "delivery-worker-network", {
    spec: {
      podSelector: { matchLabels: { component: "delivery-worker" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9464, 9465])],
      egress: [
        dnsEgressRule(),
        {
          to: [ERRORS_INGEST_ENDPOINT.peer()],
          ports: [ERRORS_INGEST_ENDPOINT.tcp()],
        },
        ...temporalTelemetryEgressRules(),
        externalHttpsEgressRule(),
        ...(activation.workerRegistryItemId === undefined
          ? []
          : [{ ports: [tcp(443)] }, kubernetesApiEgressRule()]),
        {
          to: [{ podSelector: { matchLabels: { app: "temporal-server" } } }],
          ports: [tcp(7233)],
        },
        {
          to: [DELIVERY_ENDPOINT.namespacePeer()],
          ports: [DELIVERY_ENDPOINT.tcp()],
        },
        flagsEgress(),
        // Worker poller proofs query Prometheus. NetworkPolicy matches the pod
        // port, the authenticated gateway's, not the Service's 9090.
        { to: [nsPeer("prometheus")], ports: [tcp(PROMETHEUS_GATEWAY_PORT)] },
      ],
    },
  });
  return deployment;
}
