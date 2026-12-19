import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  ConfigMap,
  Cpu,
  EnvValue,
  Secret,
  type ISecret,
  ServiceAccount,
  Volume,
} from "cdk8s-plus-31";
import { addAnthropicFederation } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import { llmArchiveEnvVars } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-archive-env.ts";
import { llmGatewayEnvVars } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import { createTemporalDomainWorker } from "./domain-worker.ts";
import { temporalWorkloadOpenAiEnv } from "./openai-workload-env.ts";
import { temporalRuntimeEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/runtime-env.ts";
import { opsSnapshotEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/ops-snapshot-env.ts";
import { rwfArchiveEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/rwf-archive-env.ts";
import {
  telemetryEnv,
  seaweedfsS3,
  FLAGS_MANAGEMENT_URL,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  AGENTS_ENDPOINT,
  DELIVERY_ENDPOINT,
  FEEDS_ENDPOINT,
  TEST_ENGINE_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { AGENTS_ACTIVE } from "@shepherdjerred/homelab/cdk8s/src/resources/agents/index.ts";
import promotionPolicy from "homelab/src/talos/seccomp/promotion-policy.json" with { type: "json" };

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

export type TemporalOperationsWorkerProps = {
  serverServiceName: string;
  secret: ISecret;
  flagsAuthSecret: ISecret;
  feedsAuthSecret: ISecret;
  analyticsAuthSecret: ISecret;
  googleWebInsightsSecret: ISecret;
  bingWebmasterSecret: ISecret;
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

export function createTemporalOperationsWorkers(
  chart: Chart,
  props: TemporalOperationsWorkerProps,
  agentsEnabled = AGENTS_ACTIVE,
) {
  // kubectl does not discover in-cluster credentials automatically. This is
  // bootstrap configuration only; the projected token remains on the pod.
  const kubeconfig = new ConfigMap(chart, "infra-worker-kubeconfig", {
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
  const infraDeployment = createTemporalDomainWorker(chart, {
    name: "temporal-infra-worker",
    component: "infra-worker",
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
      OPENAI_API_KEY: EnvValue.fromSecretValue({
        secret: props.secret,
        key: "OPENAI_API_KEY",
      }),
      ...llmGatewayEnvVars(props.secret, "temporal-infra-worker"),
      ...temporalWorkloadOpenAiEnv(props.secret, [
        "renovate-enrichment",
        "homelab-audit",
      ]),
      ...llmArchiveEnvVars(),
      ...s3Env(props.secret),
      ...githubEnv(props.secret),
      ...props.homelabAuditEnvironment,
      ...opsSnapshotEnv(props.secret, props.analyticsAuthSecret),
      STORM_DISCORD_BOT_TOKEN: EnvValue.fromSecretValue({
        secret: props.stormDiscordSecret,
        key: "DISCORD_BOT_TOKEN",
      }),
      ...(agentsEnabled
        ? {
            AGENTS_API_URL: EnvValue.fromValue(AGENTS_ENDPOINT.url),
            AGENTS_SCHEDULER_TOKEN: EnvValue.fromSecretValue({
              secret: props.secret,
              key: "AGENTS_SCHEDULER_TOKEN",
            }),
            DELIVERY_API_URL: EnvValue.fromValue(DELIVERY_ENDPOINT.url),
            DELIVERY_READ_TOKEN: EnvValue.fromSecretValue({
              secret: props.secret,
              key: "DELIVERY_READ_TOKEN",
            }),
          }
        : {}),
      // The mining-reset queue's Red Warfare recording archive.
      ...rwfArchiveEnv(props.secret),
      CLOUDFLARE_DDNS_API_TOKEN_FILE: EnvValue.fromValue(
        "/run/secrets/ddns/api-token",
      ),
      GSC_SERVICE_ACCOUNT_JSON: EnvValue.fromSecretValue({
        secret: props.googleWebInsightsSecret,
        key: "GSC_SERVICE_ACCOUNT_JSON",
      }),
      GOOGLE_WEB_INSIGHTS_API_KEY: EnvValue.fromSecretValue({
        secret: props.googleWebInsightsSecret,
        key: "GOOGLE_WEB_INSIGHTS_API_KEY",
      }),
      BING_WEBMASTER_API_KEY: EnvValue.fromSecretValue({
        secret: props.bingWebmasterSecret,
        key: "BING_WEBMASTER_API_KEY",
      }),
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
      ...telemetryEnv({ serviceName: "temporal-billing-worker" }),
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

  const repoDeployment = createTemporalDomainWorker(chart, {
    name: "temporal-repo-worker",
    component: "repo-worker",
    // Opt into the reviewed Talos Bubblewrap seccomp profile installed on
    // torvalds so Codex Agent SDK PR remediation keeps its kernel sandbox
    // without elevating this non-root UID 1000 worker or altering
    // /var/lib/git-backups/mirrors ownership.
    sandboxSeccompProfile: `profiles/${promotionPolicy.selected}`,
    cpuRequest: Cpu.millis(250),
    cpuLimit: Cpu.millis(1500),
    memoryRequest: Size.mebibytes(288),
    memoryLimit: Size.gibibytes(4),
    envVariables: {
      ...temporalRuntimeEnv(
        props.serverServiceName,
        props.secret,
        "repo",
        "temporal-repo-worker",
      ),
      ...s3Env(props.secret),
      ...githubEnv(props.secret),
      // Providers like Codex only honor review trigger comments posted by the
      // linked user account; reads and commit statuses continue using GITHUB_APP_*.
      GITHUB_REVIEW_TOKEN: EnvValue.fromSecretValue({
        secret: props.ciGithubSecret,
        key: "GITHUB_REVIEW_TOKEN",
      }),
      ...llmArchiveEnvVars(),
      DOCKERHUB_READ_CONFIG_JSON: EnvValue.fromSecretValue({
        secret: Secret.fromSecretName(
          chart,
          "repo-worker-dockerhub-reader",
          "dockerhub-pull-temporal",
        ),
        key: ".dockerconfigjson",
      }),
      OPENAI_API_KEY: EnvValue.fromSecretValue({
        secret: props.secret,
        key: "OPENAI_API_KEY",
      }),
      ...llmGatewayEnvVars(props.secret, "temporal-repo-worker"),
      ...temporalWorkloadOpenAiEnv(props.secret, [
        "deps-summary",
        "link-rot-remediation",
        "main-vuln-remediation",
      ]),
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
      FEEDS_URL: EnvValue.fromValue(FEEDS_ENDPOINT.url),
      FEEDS_MACHINE_TOKEN: EnvValue.fromSecretValue({
        secret: props.feedsAuthSecret,
        key: "FEEDS_MACHINE_TOKEN",
      }),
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

  const scoutDeployment = createTemporalDomainWorker(chart, {
    name: "temporal-scout-worker",
    serviceAccount: new ServiceAccount(
      chart,
      "temporal-scout-worker-service-account",
      {
        metadata: { name: "temporal-scout-worker" },
        automountToken: false,
      },
    ),
    component: "scout-worker",
    cpuRequest: Cpu.millis(250),
    cpuLimit: Cpu.millis(1500),
    memoryRequest: Size.mebibytes(512),
    memoryLimit: Size.gibibytes(4),
    envVariables: {
      ...temporalRuntimeEnv(
        props.serverServiceName,
        props.secret,
        "scout",
        "temporal-scout-worker",
      ),
      ...s3Env(props.secret),
      ...githubEnv(props.secret),
      DISABLE_AUTOUPDATER: EnvValue.fromValue("1"),
      OPENAI_API_KEY: EnvValue.fromSecretValue({
        secret: props.secret,
        key: "OPENAI_API_KEY",
      }),
      ...llmGatewayEnvVars(props.secret, "temporal-scout-worker"),
      ...temporalWorkloadOpenAiEnv(props.secret, [
        "scout-queue-windows",
        "scout-season-refresh",
      ]),
      TEST_ENGINE_INGEST_URL: EnvValue.fromValue(TEST_ENGINE_ENDPOINT.url),
      TEST_ENGINE_INGEST_TOKEN: EnvValue.fromSecretValue({
        secret: props.testEngineIngestSecret,
        key: "TEST_ENGINE_INGEST_TOKEN",
      }),
    },
  });

  // Scout's content jobs run here: the weekly Data Dragon refresh shells out to
  // `update-data-dragon`, whose patch analysis calls Anthropic, and the
  // splash-classification and generated-tips jobs do the same. The identity is
  // federated, so the pod holds no Anthropic secret; the subprocess inherits
  // the worker's environment and the projected token file.
  addAnthropicFederation(scoutDeployment, {
    workload: "temporal-scout-worker",
  });

  return {
    infraDeployment,
    repoDeployment,
    scoutDeployment,
    billingDeployment,
  };
}
