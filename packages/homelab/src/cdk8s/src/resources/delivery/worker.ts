import {
  temporalMetricsAddressEnv,
  temporalTelemetryEnvironment,
  temporalTelemetryEgressRules,
} from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { Size, type Chart } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  PercentOrAbsolute,
  Secret,
} from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  dnsEgressRule,
  externalHttpsEgressRule,
  kubernetesApiEgressRule,
  prometheusServerPeer,
  tailnetHttpsEgressRule,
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
  DELIVERY_ENDPOINT,
  ERRORS_INGEST_ENDPOINT,
  STREAMBOT_METRICS_ENDPOINT,
  type Endpoint,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { errorsEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";

/** Egress to one endpoint's pods on its port. */
function endpointEgress(endpoint: Endpoint) {
  return { to: [endpoint.peer()], ports: [endpoint.tcp()] };
}

function createDeliveryWorkerNetworkPolicy(
  chart: Chart,
  activation: DeliveryExecutorActivation,
) {
  new KubeNetworkPolicy(chart, "delivery-worker-network", {
    spec: {
      podSelector: { matchLabels: { component: "delivery-worker" } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9464, 9465])],
      egress: [
        dnsEgressRule(),
        endpointEgress(ERRORS_INGEST_ENDPOINT),
        ...temporalTelemetryEgressRules(),
        externalHttpsEgressRule(),
        tailnetHttpsEgressRule(),
        ...(activation.workerRegistryItemId === undefined
          ? []
          : [kubernetesApiEgressRule()]),
        {
          to: [{ podSelector: { matchLabels: { app: "temporal-server" } } }],
          ports: [tcp(7233)],
        },
        {
          to: [DELIVERY_ENDPOINT.namespacePeer()],
          ports: [DELIVERY_ENDPOINT.tcp()],
        },
        flagsEgress(),
        // The stream-idle gate reads Streambot's `GET /busy` before a media
        // release restarts it.
        endpointEgress(STREAMBOT_METRICS_ENDPOINT),
        // Worker poller proofs query Prometheus. NetworkPolicy matches the pod
        // port, the authenticated gateway's, not the Service's 9090.
        {
          to: [prometheusServerPeer()],
          ports: [tcp(PROMETHEUS_GATEWAY_PORT)],
        },
      ],
    },
  });
}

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
  const item = onePasswordSecret(
    chart,
    "delivery-executor",
    activation.executorItemId,
  );
  const secret = Secret.fromSecretName(
    chart,
    "delivery-executor-secret",
    item.name,
  );
  const argoItem = onePasswordSecret(
    chart,
    "delivery-argocd",
    activation.argocdItemId,
  );
  const argoSecret = Secret.fromSecretName(
    chart,
    "delivery-argocd-secret",
    argoItem.name,
  );
  const staticStorageEnvironment: Record<string, EnvValue> = {};
  const channelEnvironment: Record<string, EnvValue> = {};
  const registryEnvironment: Record<string, EnvValue> = {};
  if (activation.workerRegistryItemId !== undefined) {
    const registryItem = onePasswordSecret(
      chart,
      "delivery-runtime-registry",
      activation.workerRegistryItemId,
      { type: "kubernetes.io/dockerconfigjson" },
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
    const staticItem = onePasswordSecret(
      chart,
      "delivery-static-storage",
      activation.staticStorageItemId,
    );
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
    const npmItem = onePasswordSecret(
      chart,
      "delivery-npm-channel",
      activation.npmChannelItemId,
    );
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
    const cacheItem = onePasswordSecret(
      chart,
      "delivery-static-cache",
      activation.staticCacheItemId,
    );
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
    // Stateless activity worker (no PVCs, maxConcurrentActivityTaskExecutions=4):
    // RollingUpdate keeps a replacement poller ready before terminating the old pod.
    strategy: DeploymentStrategy.rollingUpdate({
      maxSurge: PercentOrAbsolute.absolute(1),
      maxUnavailable: PercentOrAbsolute.absolute(0),
    }),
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
      ...errorsEnv({
        projectId: 12,
        publicKey: "5631d27e8c23446cb988ff1c653fdb1c",
      }),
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
  createDeliveryWorkerNetworkPolicy(chart, activation);
  return deployment;
}
