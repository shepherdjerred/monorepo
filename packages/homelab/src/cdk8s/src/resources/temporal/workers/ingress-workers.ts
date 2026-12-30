import type { Chart } from "cdk8s";
import { tailnetService } from "homelab/src/platform-model.ts";
import { Size } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  type ISecret,
  PercentOrAbsolute,
  Pods,
} from "cdk8s-plus-31";
import {
  createTemporalDomainWorker,
  statelessWorkerRollingUpdate,
} from "./domain-worker.ts";
import { sleepWebhookEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/http-services.ts";
import { temporalRuntimeEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/runtime-env.ts";
import { createTemporalWorkerHttpServices } from "./worker-http-services.ts";
import { MAIL_API_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { seaweedfsS3 } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { SUPPORT_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/resources/support/index.ts";
import { supportGitHubBridgeCredentials } from "@shepherdjerred/homelab/cdk8s/src/resources/support/github-credentials.ts";

export function createTemporalIngressWorkers(
  chart: Chart,
  props: {
    serverServiceName: string;
    secret: ISecret;
    photonSecret: ISecret;
    supportGitHubActive: boolean;
  },
) {
  const gatewayDeployment = createTemporalDomainWorker(chart, {
    name: "temporal-gateway",
    component: "gateway",
    // Keep accepting webhooks while the replacement reconciles schedules.
    // Its health endpoint starts after the HTTP listeners. This worker has
    // no shared volume or singleton event subscription.
    strategy: DeploymentStrategy.rollingUpdate({
      maxSurge: PercentOrAbsolute.absolute(1),
      maxUnavailable: PercentOrAbsolute.absolute(0),
    }),
    // The namespace initializer must create prod and beta before this control
    // worker starts. Keep the gateway with the other namespace-scoped workers
    // in wave 2, after the initializer's wave 1 hook completes.
    syncWave: 2,
    cpuRequest: Cpu.millis(100),
    memoryRequest: Size.mebibytes(256),
    ports: [
      { number: 9466, name: "gh-webhook" },
      { number: 9467, name: "agent-tasks" },
      { number: 9468, name: "xc-webhook" },
      { number: 9469, name: "sleep-webhook" },
    ],
    envVariables: {
      ...temporalRuntimeEnv(
        props.serverServiceName,
        props.secret,
        "control",
        "temporal-gateway",
      ),
      TEMPORAL_SCHEDULE_RECONCILIATION: EnvValue.fromValue("auto"),
      GITHUB_WEBHOOK_SECRET: EnvValue.fromSecretValue({
        secret: props.secret,
        key: "GITHUB_WEBHOOK_SECRET",
      }),
      GITHUB_WEBHOOK_PORT: EnvValue.fromValue("9466"),
      ...(props.supportGitHubActive
        ? supportGitHubBridgeCredentials(chart, ["SUPPORT_GITHUB_INGEST_TOKEN"])
        : {}),
      AGENT_TASK_API_PORT: EnvValue.fromValue("9467"),
      AGENT_TASK_API_TOKEN: EnvValue.fromSecretValue({
        secret: props.secret,
        key: "AGENT_TASK_API_TOKEN",
      }),
      SPECTRUM_PROJECT_ID: EnvValue.fromSecretValue({
        secret: props.photonSecret,
        key: "SPECTRUM_PROJECT_ID",
      }),
      SPECTRUM_PROJECT_SECRET: EnvValue.fromSecretValue({
        secret: props.photonSecret,
        key: "SPECTRUM_PROJECT_SECRET",
      }),
      SPECTRUM_WEBHOOK_SECRET: EnvValue.fromSecretValue({
        secret: props.photonSecret,
        key: "SPECTRUM_WEBHOOK_SECRET",
      }),
      // AGENT_CHAT_DISCORD_TOKEN is intentionally omitted until provisioned in
      // temporal-worker-secrets (no optional secretKeyRefs; the gateway skips
      // Discord ingress cleanly when the env var is absent).
      ...sleepWebhookEnv(props.secret),
      XCODE_CLOUD_WEBHOOK_PORT: EnvValue.fromValue("9468"),
      XCODE_CLOUD_WEBHOOK_TOKEN: EnvValue.fromSecretValue({
        secret: props.secret,
        key: "XCODE_CLOUD_WEBHOOK_TOKEN",
      }),
      ALERTMANAGER_URL: EnvValue.fromValue(
        "http://prometheus-kube-prometheus-alertmanager.prometheus:9093",
      ),
    },
  });
  // Restart the gateway when the 1Password Operator adds or rotates any
  // referenced secret value so the process observes the new environment
  // without a manual rollout.
  gatewayDeployment.metadata.addAnnotation(
    "operator.1password.io/auto-restart",
    "true",
  );
  createTemporalWorkerHttpServices(
    chart,
    Pods.select(chart, "temporal-gateway-http-selector", {
      labels: { component: "gateway" },
    }),
  );
  if (props.supportGitHubActive) {
    new KubeNetworkPolicy(chart, "temporal-gateway-support-egress", {
      metadata: { name: "temporal-gateway-support-egress" },
      spec: {
        podSelector: { matchLabels: { component: "gateway" } },
        policyTypes: ["Egress"],
        egress: [
          { to: [SUPPORT_ENDPOINT.peer()], ports: [SUPPORT_ENDPOINT.tcp()] },
        ],
      },
    });
  }

  // Keeps the default Recreate strategy: runs the singleton Home Assistant
  // WebSocket event bridge (`runsEventBridge: true`), whose in-process
  // handlers directly execute non-idempotent HA REST actions (Hue room
  // toggles, bedroom sleep toggle, Audi engine button) that would double-fire
  // across overlapping pods.
  const homeDeployment = createTemporalDomainWorker(chart, {
    name: "temporal-home-worker",
    component: "home-worker",
    cpuRequest: Cpu.millis(100),
    memoryRequest: Size.mebibytes(288),
    envVariables: {
      ...temporalRuntimeEnv(
        props.serverServiceName,
        props.secret,
        "home",
        "temporal-home-worker",
      ),
      HA_URL: EnvValue.fromValue(tailnetService("homeassistant").origin),
      HA_TOKEN: EnvValue.fromSecretValue({
        secret: props.secret,
        key: "HA_TOKEN",
      }),
    },
  });

  const reportsDeployment = createTemporalDomainWorker(chart, {
    name: "temporal-reports-worker",
    component: "reports-worker",
    strategy: statelessWorkerRollingUpdate(),
    cpuRequest: Cpu.millis(100),
    memoryRequest: Size.mebibytes(352),
    envVariables: {
      ...temporalRuntimeEnv(
        props.serverServiceName,
        props.secret,
        "reports",
        "temporal-reports-worker",
      ),
      S3_ENDPOINT: EnvValue.fromValue(seaweedfsS3.endpoint),
      S3_REGION: EnvValue.fromValue("us-east-1"),
      S3_FORCE_PATH_STYLE: EnvValue.fromValue("true"),
      AWS_ACCESS_KEY_ID: EnvValue.fromSecretValue({
        secret: props.secret,
        key: "AWS_ACCESS_KEY_ID",
      }),
      AWS_SECRET_ACCESS_KEY: EnvValue.fromSecretValue({
        secret: props.secret,
        key: "AWS_SECRET_ACCESS_KEY",
      }),
      MAIL_API_URL: EnvValue.fromValue(MAIL_API_ENDPOINT.url),
      MAIL_API_TOKEN: EnvValue.fromSecretValue({
        secret: props.secret,
        key: "MAIL_API_TOKEN",
      }),
      ALERTMANAGER_URL: EnvValue.fromValue(
        "http://prometheus-kube-prometheus-alertmanager.prometheus:9093",
      ),
      OPS_DASHBOARD_URL: EnvValue.fromValue(
        "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341",
      ),
      OPS_INGEST_TOKEN: EnvValue.fromSecretValue({
        secret: props.secret,
        key: "OPS_INGEST_TOKEN",
      }),
    },
  });

  return { gatewayDeployment, homeDeployment, reportsDeployment };
}
