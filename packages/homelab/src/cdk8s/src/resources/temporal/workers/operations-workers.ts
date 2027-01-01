import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { supportModerationWorkerToken } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/support-moderation.ts";
import { temporalProducerEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/merge/producers.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  ConfigMap,
  Cpu,
  EnvValue,
  Secret,
  type ISecret,
  type ServiceAccount,
  Volume,
} from "cdk8s-plus-31";
import { llmGatewayEnvVars } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import { billingLedgerEnv } from "./billing-ledger-env.ts";
import { createBrowserFreshnessAccess } from "./browser-freshness.ts";
import { codexCloneWorker } from "./clone-scratch.ts";
import { createStormStaffRetentionAccess } from "./storm-staff-retention.ts";
import {
  createTemporalDomainWorker,
  statelessWorkerRollingUpdate,
} from "./domain-worker.ts";
import { temporalWorkerGatewayEnv } from "./openai-workload-env.ts";
import {
  deliveryReadEnv,
  repoWorkerServiceEnv,
  webInsightsWorkerEnv,
} from "./worker-secrets.ts";
import { temporalRuntimeEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/runtime-env.ts";
import { opsSnapshotEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/ops-snapshot-env.ts";
import { rwfArchiveEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/rwf-archive-env.ts";
import {
  seaweedfsS3,
  FLAGS_MANAGEMENT_URL,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  AGENTS_ENDPOINT,
  SUPPORT_ENDPOINT,
  TEST_ENGINE_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { AGENTS_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/agents/index.ts";

function s3Env(secret: ISecret): Record<string, EnvValue> {
  return {
    S3_ENDPOINT: EnvValue.fromValue(seaweedfsS3.endpoint),
    S3_REGION: EnvValue.fromValue("us-east-1"),
    AWS_REGION: EnvValue.fromValue("us-east-1"),
    AWS_DEFAULT_REGION: EnvValue.fromValue("us-east-1"),
    S3_FORCE_PATH_STYLE: EnvValue.fromValue("true"),
    AWS_ACCESS_KEY_ID: EnvValue.fromSecretValue({
      secret,
      key: "AWS_ACCESS_KEY_ID",
    }),
    AWS_SECRET_ACCESS_KEY: EnvValue.fromSecretValue({
      secret,
      key: "AWS_SECRET_ACCESS_KEY",
    }),
  };
}

export function githubEnv(secret: ISecret): Record<string, EnvValue> {
  return {
    GITHUB_APP_ID: EnvValue.fromSecretValue({
      secret,
      key: "GITHUB_APP_ID",
    }),
    GITHUB_APP_INSTALLATION_ID: EnvValue.fromSecretValue({
      secret,
      key: "GITHUB_APP_INSTALLATION_ID",
    }),
    GITHUB_APP_PRIVATE_KEY: EnvValue.fromSecretValue({
      secret,
      key: "GITHUB_APP_PRIVATE_KEY",
    }),
    GIT_AUTHOR_NAME: EnvValue.fromValue("temporal-worker[bot]"),
    GIT_AUTHOR_EMAIL: EnvValue.fromValue("temporal-worker@homelab.local"),
    GIT_COMMITTER_NAME: EnvValue.fromValue("temporal-worker[bot]"),
    GIT_COMMITTER_EMAIL: EnvValue.fromValue("temporal-worker@homelab.local"),
  };
}

/** Other first-party services that the infra worker's Activities call. */
const infraServiceAccess = (chart: Chart) => ({
  SUPPORT_MODERATION_ORIGIN: EnvValue.fromValue(SUPPORT_ENDPOINT.url),
  SUPPORT_MODERATION_WORKER_TOKEN: supportModerationWorkerToken(chart),
  ...createBrowserFreshnessAccess(chart),
  ...createStormStaffRetentionAccess(chart),
});

export type TemporalOperationsWorkerProps = {
  serverServiceName: string;
  secret: ISecret;
  flagsAuthSecret: ISecret;
  feedsAuthSecret: ISecret;
  orangeAuthSecret: ISecret;
  irisBackupSecret: ISecret;
  analyticsAuthSecret: ISecret;
  googleWebInsightsSecret: ISecret;
  bingWebmasterSecret: ISecret;
  cloudflareWebInsightsSecret: ISecret;
  backblazeInventorySecret: ISecret;
  appleAscSecret: ISecret;
  stormDiscordSecret: ISecret;
  ciGithubSecret: ISecret;
  testEngineIngestSecret: ISecret;
  infraServiceAccount: ServiceAccount;
  homelabAuditEnvironment: Record<string, EnvValue>;
  talosConfigVolume: Volume;
  ddnsApiTokenVolume: Volume;
  gitBackupTokenVolume: Volume;
  gitMirrorCacheVolume: Volume;
  billingSecret: ISecret;
  billingAntiCaptchaSecret: ISecret;
  billingAirVpnSecret: ISecret;
};

function producerEnvironment(
  chart: Chart,
  props: TemporalOperationsWorkerProps,
  role: "repo" | "scout",
) {
  const component = `${role}-worker` as const;
  const name = "temporal-" + component;
  return {
    ...temporalRuntimeEnv(props.serverServiceName, props.secret, role, name),
    ...temporalProducerEnv(chart, component),
    ...s3Env(props.secret),
    ...githubEnv(props.secret),
    ...llmGatewayEnvVars(props.secret, name),
  };
}

function agentsClientEnv(
  secret: ISecret,
  enabled: boolean,
): Record<string, EnvValue> {
  if (!enabled) return {};
  return {
    AGENTS_API_URL: EnvValue.fromValue(AGENTS_ENDPOINT.url),
    AGENTS_SCHEDULER_TOKEN: EnvValue.fromSecretValue({
      secret,
      key: "AGENTS_SCHEDULER_TOKEN",
    }),
  };
}

function createInfraKubeconfig(chart: Chart): ConfigMap {
  // kubectl does not discover in-cluster credentials automatically. This is
  // bootstrap configuration only; the projected token remains on the pod.
  return new ConfigMap(chart, "infra-worker-kubeconfig", {
    metadata: { name: "temporal-infra-worker-kubeconfig" },
    data: {
      config: JSON.stringify({
        apiVersion: "v1",
        kind: "Config",
        clusters: [
          {
            name: "in-cluster",
            cluster: {
              server: "https://kubernetes.default.svc",
              "certificate-authority":
                "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
            },
          },
        ],
        users: [
          {
            name: "service-account",
            user: {
              tokenFile: "/var/run/secrets/kubernetes.io/serviceaccount/token",
            },
          },
        ],
        contexts: [
          {
            name: "in-cluster",
            context: { cluster: "in-cluster", user: "service-account" },
          },
        ],
        "current-context": "in-cluster",
      }),
    },
  });
}

export function createTemporalOperationsWorkers(
  chart: Chart,
  props: TemporalOperationsWorkerProps,
  agentsEnabled = AGENTS_ACTIVE,
) {
  const kubeconfig = createInfraKubeconfig(chart);
  const infraDeployment = createTemporalDomainWorker(chart, {
    name: "temporal-infra-worker",
    component: "infra-worker",
    strategy: statelessWorkerRollingUpdate(),
    serviceAccount: props.infraServiceAccount,
    automountServiceAccountToken: true,
    cpuRequest: Cpu.millis(500),
    cpuLimit: Cpu.millis(1500),
    // Measured p95 working set (7d, 2026-10-31) is 2.0Gi, max 3.9Gi.
    memoryRequest: Size.mebibytes(2176),
    memoryLimit: Size.gibibytes(6),
    envVariables: {
      ...temporalRuntimeEnv(
        props.serverServiceName,
        props.secret,
        "infra",
        "temporal-infra-worker",
      ),
      NODE_EXTRA_CA_CERTS: EnvValue.fromValue(
        "/var/run/secrets/kubernetes.io/serviceaccount/ca.crt",
      ),
      KUBECONFIG: EnvValue.fromValue("/etc/kubernetes/infra-worker/config"),
      DISABLE_AUTOUPDATER: EnvValue.fromValue("1"),
      ...temporalWorkerGatewayEnv(chart, props.secret, {
        caller: "temporal-infra-worker",
        workloads: ["renovate-enrichment", "homelab-audit"],
        batchReconciliation: true,
      }),
      ...seaweedfsS3.bucketEnv("REPORT_RECEIPT_BUCKET", "temporal"),
      ...s3Env(props.secret),
      ...githubEnv(props.secret),
      ...props.homelabAuditEnvironment,
      ...opsSnapshotEnv(chart, props.secret, props.analyticsAuthSecret),
      STORM_DISCORD_BOT_TOKEN: EnvValue.fromSecretValue({
        secret: props.stormDiscordSecret,
        key: "DISCORD_BOT_TOKEN",
      }),
      ...agentsClientEnv(props.secret, agentsEnabled),
      ...(agentsEnabled ? deliveryReadEnv(props.secret) : {}),
      ...infraServiceAccess(chart),
      // The mining-reset queue's Red Warfare recording archive.
      ...rwfArchiveEnv(props.secret),
      CLOUDFLARE_DDNS_API_TOKEN_FILE: EnvValue.fromValue(
        "/run/secrets/ddns/api-token",
      ),
      ...webInsightsWorkerEnv(props),
      ASC_ISSUER_ID: EnvValue.fromSecretValue({
        secret: props.appleAscSecret,
        key: "issuer-id",
      }),
      ASC_KEY_ID: EnvValue.fromSecretValue({
        secret: props.appleAscSecret,
        key: "key-id",
      }),
      ASC_PRIVATE_KEY: EnvValue.fromSecretValue({
        secret: props.appleAscSecret,
        key: "credential",
      }),
    },
    volumeMounts: [
      {
        path: "/etc/kubernetes/infra-worker",
        volume: Volume.fromConfigMap(
          chart,
          "infra-worker-kubeconfig-volume",
          kubeconfig,
        ),
        readOnly: true,
      },
      {
        path: "/etc/talos",
        volume: props.talosConfigVolume,
        readOnly: true,
      },
      {
        path: "/run/secrets/ddns",
        volume: props.ddnsApiTokenVolume,
        readOnly: true,
      },
    ],
  });

  const billingDeployment = createTemporalDomainWorker(chart, {
    name: "temporal-billing-worker",
    component: "billing-worker",
    strategy: statelessWorkerRollingUpdate(),
    featureFlagsEnabled: false,
    automountServiceAccountToken: false,
    cpuRequest: Cpu.millis(100),
    cpuLimit: Cpu.millis(500),
    memoryRequest: Size.mebibytes(256),
    memoryLimit: Size.mebibytes(512),
    envVariables: {
      ...temporalAddressEnv(props.serverServiceName),
      TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
      ...temporalMetricsAddressEnv(),
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("billing"),
      FEATURE_FLAGS_MODE: EnvValue.fromValue("disabled"),
      ENVIRONMENT: EnvValue.fromValue("production"),
      ...billingLedgerEnv(chart),
      OPENAI_ADMIN_KEY: EnvValue.fromSecretValue({
        secret: props.billingSecret,
        key: "OPENAI_ADMIN_KEY",
      }),
      // Read-only cost reports for every Anthropic workspace. Alerting on the
      // result lives in Prometheus, so this worker no longer posts to
      // Alertmanager itself.
      ANTHROPIC_ADMIN_API_KEY: EnvValue.fromSecretValue({
        secret: props.billingSecret,
        key: "ANTHROPIC_ADMIN_API_KEY",
      }),
      ANTI_CAPTCHA_API_KEY: EnvValue.fromSecretValue({
        secret: props.billingAntiCaptchaSecret,
        key: "credential",
      }),
      AIRVPN_API_KEY: EnvValue.fromSecretValue({
        secret: props.billingAirVpnSecret,
        key: "API_KEY",
      }),
    },
  });

  // Recreate: mounts RWO ZFS PVCs (scratch /tmp + git-mirror-cache).
  const repoDeployment = createTemporalDomainWorker(chart, {
    name: "temporal-repo-worker",
    component: "repo-worker",
    cpuRequest: Cpu.millis(250),
    cpuLimit: Cpu.millis(1500),
    memoryRequest: Size.mebibytes(288),
    ...codexCloneWorker("temporal-repo-worker-scratch"),
    envVariables: {
      ...producerEnvironment(chart, props, "repo"),
      // Providers like Codex only honor review trigger comments posted by the
      // linked user account; reads and commit statuses continue using GITHUB_APP_*.
      GITHUB_REVIEW_TOKEN: EnvValue.fromSecretValue({
        secret: props.ciGithubSecret,
        key: "GITHUB_REVIEW_TOKEN",
      }),
      DOCKERHUB_READ_CONFIG_JSON: EnvValue.fromSecretValue({
        secret: Secret.fromSecretName(
          chart,
          "repo-worker-dockerhub-reader",
          "dockerhub-pull-temporal",
        ),
        key: ".dockerconfigjson",
      }),
      ...seaweedfsS3.bucketEnv("REPORT_RECEIPT_BUCKET", "temporal"),
      ...seaweedfsS3.bucketEnv("S3_BUCKET_NAME", "temporal"),
      S3_KEY: EnvValue.fromValue("data/manifest.json"),
      WOODPECKER_TOKEN: EnvValue.fromSecretValue({
        secret: props.secret,
        key: "WOODPECKER_TOKEN",
      }),
      WOODPECKER_REPO_ID: EnvValue.fromValue("1"),
      // HTTP origin, not the agent gRPC endpoint WOODPECKER_SERVER names.
      WOODPECKER_URL: EnvValue.fromValue("https://woodpecker.sjer.red"),
      ALERTMANAGER_URL: EnvValue.fromValue(
        "http://prometheus-kube-prometheus-alertmanager.prometheus:9093",
      ),
      FLAGS_URL: EnvValue.fromValue(FLAGS_MANAGEMENT_URL),
      FLAGS_MACHINE_TOKEN: EnvValue.fromSecretValue({
        secret: props.flagsAuthSecret,
        key: "FLAGS_MACHINE_TOKEN",
      }),
      ...repoWorkerServiceEnv(props),
      ...agentsClientEnv(props.secret, agentsEnabled),
      ...seaweedfsS3.bucketEnv("GIT_BACKUP_S3_BUCKET", "temporal"),
      GIT_BACKUP_GITHUB_TOKEN_FILE: EnvValue.fromValue(
        "/run/secrets/git-backup/password",
      ),
      GIT_BACKUP_MIRROR_DIR: EnvValue.fromValue("/var/lib/git-backups/mirrors"),
    },
    volumeMounts: [
      {
        path: "/run/secrets/git-backup",
        volume: props.gitBackupTokenVolume,
        readOnly: true,
      },
      {
        path: "/var/lib/git-backups/mirrors",
        volume: props.gitMirrorCacheVolume,
      },
    ],
  });
  repoDeployment.metadata.addAnnotation(
    "operator.1password.io/auto-restart",
    "true",
  );

  // Recreate: mounts RWO ZFS PVC temporal-scout-worker-scratch at /tmp.
  const scoutDeployment = createTemporalDomainWorker(chart, {
    name: "temporal-scout-worker",
    component: "scout-worker",
    cpuRequest: Cpu.millis(250),
    cpuLimit: Cpu.millis(1500),
    memoryRequest: Size.mebibytes(512),
    ...codexCloneWorker("temporal-scout-worker-scratch"),
    envVariables: {
      ...producerEnvironment(chart, props, "scout"),
      DISABLE_AUTOUPDATER: EnvValue.fromValue("1"),
      TEST_ENGINE_INGEST_URL: EnvValue.fromValue(TEST_ENGINE_ENDPOINT.url),
      TEST_ENGINE_INGEST_TOKEN: EnvValue.fromSecretValue({
        secret: props.testEngineIngestSecret,
        key: "TEST_ENGINE_INGEST_TOKEN",
      }),
    },
  });

  return {
    infraDeployment,
    repoDeployment,
    scoutDeployment,
    billingDeployment,
  };
}
