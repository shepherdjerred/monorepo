import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import {
  Cpu,
  Deployment,
  DeploymentStrategy,
  EnvValue,
  Protocol,
  SeccompProfileType,
  Secret,
  Service,
  Volume,
  type VolumeMount,
} from "cdk8s-plus-31";
import type { Chart } from "cdk8s";
import { Duration, Size } from "cdk8s";
import {
  withCommonProps,
  setRevisionHistoryLimit,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import type { Stage } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/scout.ts";
import { match } from "ts-pattern";
import { ZfsNvmeVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import { llmArchiveEnvVars } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-archive-env.ts";
import {
  addAnthropicFederation,
  createAnthropicFederationServiceAccount,
  llmGatewayEnvVars,
} from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import {
  applyZfsVolumeSelinuxRelabeling,
  zfsVolumeSelinuxLevels,
} from "@shepherdjerred/homelab/cdk8s/src/misc/selinux.ts";
import { scoutAnalyticsConfiguration } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/analytics.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  createScoutGatewayDeployment,
  SCOUT_DUCKDB_SCRATCH,
} from "@shepherdjerred/homelab/cdk8s/src/resources/scout/gateway.ts";
import { createScoutActivityWorkerDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/activity-worker.ts";
import { scoutPostgreSQLServerName } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/scout-db.ts";
import { homelabCaBundleVolume } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";
import { HOMELAB_CA_BUNDLE_FILE } from "@shepherdjerred/ops-model/kubernetes/homelab-ca.ts";
import { scoutRuntimeProbes } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/probes.ts";
import {
  riotRsoEnv,
  SCOUT_RSO_PROVISIONED,
} from "@shepherdjerred/homelab/cdk8s/src/resources/scout/riot-rso.ts";
import {
  createScoutTemporalMetricsServiceMonitor,
  scoutTemporalMetricsContainerPort,
  scoutTemporalMetricsEnv,
  scoutTemporalMetricsServicePort,
} from "@shepherdjerred/homelab/cdk8s/src/resources/scout/temporal-metrics.ts";
import {
  telemetryEnv,
  bugsinkEnv,
  seaweedfsS3,
  flagsEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";

const VOICE_OPENAI_API_KEY_FILE = "/run/secrets/scout-openai/OPENAI_API_KEY";
const DATABASE_CA_DIRECTORY = "/run/scout-db-ca";

export function createScoutDeployment(
  chart: Chart,
  stage: Stage,
  bootstrap?: { riotSignOnProvisioned: boolean },
) {
  const analytics = scoutAnalyticsConfiguration(stage);
  const serviceAccount = createAnthropicFederationServiceAccount(
    chart,
    `scout-${stage}`,
  );
  const deployment = new Deployment(chart, "scout-backend", {
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
    progressDeadline: Duration.seconds(2400),
    terminationGracePeriod: Duration.seconds(45),
    serviceAccount,
    securityContext: {},
    // Stable pod label so the namespace NetworkPolicies select only the
    // backend — a bare podSelector would also catch the Patroni/Spilo
    // postgres pods and cut them off from the Kubernetes API.
    podMetadata: {
      labels: { app: "scout-backend" },
    },
    metadata: {
      annotations: {
        "ignore-check.kube-linter.io/run-as-non-root":
          "Scout requires flexible user permissions",
        "ignore-check.kube-linter.io/no-read-only-root-fs":
          "Scout requires a writable filesystem for the report lake",
      },
    },
  });
  const { itemId, applicationId, selinuxLevel, cpuRequest, memoryRequest } =
    match(stage)
      .with("beta", () => {
        return {
          itemId: "rtu44pohnp5ixdp2njuv5f6t2e",
          applicationId: "1311755320745394317",
          selinuxLevel: zfsVolumeSelinuxLevels.scoutBeta,
          cpuRequest: Cpu.millis(50),
          // 14d p95 to 2026-11-08: RSS 2.68Gi, working set 2.41Gi. The gateway
          // owns voice and reserves its own resident baseline; voice and report
          // peaks share the node's burst memory within their limits.
          memoryRequest: Size.mebibytes(2816),
        };
      })
      .with("prod", () => {
        return {
          itemId: "pacrc4wfbtct4y3qazkvazop5a",
          applicationId: "1182800769188110366",
          selinuxLevel: zfsVolumeSelinuxLevels.scoutProd,
          cpuRequest: Cpu.millis(100),
          // 14d p95 to 2026-11-08: RSS 2.66Gi, working set 2.20Gi.
          memoryRequest: Size.mebibytes(2816),
        };
      })
      .exhaustive();

  const onePasswordItem = onePasswordSecret(chart, "scout-for-lol-1p", itemId);
  // The Discord-voice OpenAI credential. A dedicated item rather than a field
  // on scout-for-lol-1p so it rotates on its own (OpenTofu mints it as the
  // dated `scout-voice-*` service account). Both stages reference the same
  // single vault item: one key, deliberately shared. The application pod
  // reads it for the Scout Desktop voice-turn route; the beta gateway reads
  // it for Discord voice.
  const voiceOpenAiSecret = Secret.fromSecretName(
    chart,
    "scout-openai-secret",
    onePasswordSecret(chart, "scout-openai-1p", "scout-openai", {
      name: "scout-openai",
    }).name,
  );
  // PostgreSQL credentials secret generated by postgres-operator
  // ({username}.{cluster}.credentials...; see resources/postgres/scout-db.ts).
  // Scout is PostgreSQL-only: DATABASE_URL is composed via K8s $(VAR)
  // substitution, which only sees env vars defined EARLIER in the list — so
  // ...dbEnv must be spread FIRST in baseEnvVariables (same load-bearing
  // ordering as Bugsink).
  const pgSecretRef = Secret.fromSecretName(
    chart,
    "scout-pg-secret-ref",
    `scout.scout-${stage}-postgresql.credentials.postgresql.acid.zalan.do`,
  );
  const databaseTrustMount: VolumeMount = {
    path: DATABASE_CA_DIRECTORY,
    volume: homelabCaBundleVolume(chart, "scout-database-trust"),
    readOnly: true,
  };
  const databaseTls = new URLSearchParams({
    sslmode: "verify-full",
    sslrootcert: `${DATABASE_CA_DIRECTORY}/${HOMELAB_CA_BUNDLE_FILE}`,
  });
  const dbEnv: Record<string, EnvValue> = {
    DB_USER: EnvValue.fromSecretValue({
      secret: pgSecretRef,
      key: "username",
    }),
    DB_PASSWORD: EnvValue.fromSecretValue({
      secret: pgSecretRef,
      key: "password",
    }),
    DATABASE_URL: EnvValue.fromValue(
      `postgresql://$(DB_USER):$(DB_PASSWORD)@${scoutPostgreSQLServerName(stage)}:5432/scout?${databaseTls.toString()}`,
    ),
  };

  const localPathVolume = new ZfsNvmeVolume(chart, "scout-storage-claim", {
    // A full report-lake rebuild writes large timeline NDJSON intermediates
    // and Parquet output beside retained builds before garbage collection.
    // The snapshot-inclusive quota on the 128Gi prod claim left only 26Gi
    // available during a rebuild, causing EDQUOT. Expand prod to 256Gi while
    // keeping the independently sized beta claim unchanged.
    storage: Size.gibibytes(stage === "prod" ? 256 : 48),
  });
  const dataVolumeMount = {
    path: "/data",
    volume: Volume.fromPersistentVolumeClaim(
      chart,
      "scout-volume",
      localPathVolume.claim,
    ),
  };
  // The Scout application pods require the credential: a missing Secret is a
  // provisioning failure and must stop the rollout (fail-fast secrets rule).
  const appVoiceSecretMount = {
    path: "/run/secrets/scout-openai",
    volume: Volume.fromSecret(
      chart,
      "scout-openai-app-volume",
      voiceOpenAiSecret,
      { optional: false },
    ),
  };
  // Both the Scout application pod and the beta gateway require the synced
  // `scout-openai` Secret (fail-fast secrets rule — no optional secret mounts).
  const voiceSecretMount = {
    path: "/run/secrets/scout-openai",
    volume: Volume.fromSecret(chart, "scout-openai-volume", voiceOpenAiSecret, {
      optional: false,
    }),
  };
  const scratchMount = {
    path: SCOUT_DUCKDB_SCRATCH.path,
    volume: Volume.fromEmptyDir(
      chart,
      "scout-duckdb-scratch",
      "duckdb-scratch",
      {
        sizeLimit: SCOUT_DUCKDB_SCRATCH.sizeLimit,
      },
    ),
  };
  const volumeMounts = [
    dataVolumeMount,
    scratchMount,
    appVoiceSecretMount,
    databaseTrustMount,
  ];

  const baseEnvVariables = {
    ...dbEnv,
    APPLICATION_ID: EnvValue.fromValue(applicationId),
    AWS_ACCESS_KEY_ID: EnvValue.fromSecretValue({
      secret: Secret.fromSecretName(
        chart,
        "aws-access-key-id",
        onePasswordItem.name,
      ),
      key: "AWS_ACCESS_KEY_ID",
    }),
    AWS_SECRET_ACCESS_KEY: EnvValue.fromSecretValue({
      secret: Secret.fromSecretName(
        chart,
        "aws-access-key-secret",
        onePasswordItem.name,
      ),
      key: "AWS_SECRET_ACCESS_KEY",
    }),
    AWS_ENDPOINT_URL: EnvValue.fromValue(seaweedfsS3.endpoint),
    // S3_ENDPOINT mirrors AWS_ENDPOINT_URL for llm-observability + any other
    // tool that reads the SDK-style env var rather than the AWS-CLI one.
    S3_ENDPOINT: EnvValue.fromValue(seaweedfsS3.endpoint),
    S3_FORCE_PATH_STYLE: EnvValue.fromValue("true"),
    AWS_REGION: EnvValue.fromValue("us-east-1"),
    // OpenTelemetry → Tempo. The scout-backend tracing.ts bootstrap gates on
    // TELEMETRY_ENABLED.
    ...telemetryEnv({ serviceName: "scout-backend", serviceNameFirst: true }),
    ...temporalAddressEnv(),
    ...llmArchiveEnvVars(),
    DISCORD_TOKEN: EnvValue.fromSecretValue({
      secret: Secret.fromSecretName(
        chart,
        "discord-token-secret",
        onePasswordItem.name,
      ),
      key: "DISCORD_TOKEN",
    }),
    RIOT_API_KEY: EnvValue.fromSecretValue({
      secret: Secret.fromSecretName(
        chart,
        "riot-api-key-secret",
        onePasswordItem.name,
      ),
      key: "RIOT_API_KEY",
    }),
    ...seaweedfsS3.bucketEnv("S3_BUCKET_NAME", `scout-${stage}`),
    ...seaweedfsS3.bucketEnv("SUPPORT_BUCKET_NAME", `scout-${stage}`),
    ...bugsinkEnv(
      Secret.fromSecretName(chart, "bugsink-dsn-secret", onePasswordItem.name),
    ),
    ENVIRONMENT: EnvValue.fromValue(stage),
    // Bootstrap for the flag client — these cannot come from a flag.
    ...flagsEnv({ deployment: `scout/${stage}` }),
    TEMPORAL_NAMESPACE: EnvValue.fromValue(stage),
    // Scout owns and reconciles report schedules in its stage namespace.
    TEMPORAL_SCHEDULE_RECONCILIATION: EnvValue.fromValue("auto"),
    ANALYTICS_WRITE_TOKEN: EnvValue.fromValue(analytics.projectToken),
    ANALYTICS_INGEST_URL: EnvValue.fromValue(analytics.apiHost),
    ANALYTICS_SITE_KEY: EnvValue.fromValue(analytics.siteKey),
    ANALYTICS_SITE_HOSTNAME: EnvValue.fromValue(analytics.siteHostname),
    // Parquet "report lake" queried by the DuckDB report engine. Disposable
    // derived data on the PVC; rebuilt from S3 by the report-lake compaction
    // crons.
    REPORT_LAKE_DIR: EnvValue.fromValue("/data/report-lake"),
    // DuckDB for reports and Explore: generous on purpose, since both answer
    // open questions over the whole lake. A query past memory_limit spills to
    // the scratch volume (SCOUT_DUCKDB_SCRATCH) instead of failing. Only the
    // pods that serve those queries get these explicitly so dev and worker
    // processes can still choose their own resource budgets.
    REPORT_DUCKDB_THREADS: EnvValue.fromValue("4"),
    REPORT_DUCKDB_MEMORY_LIMIT: EnvValue.fromValue("3GB"),
    REPORT_DUCKDB_TEMP_DIR: EnvValue.fromValue(SCOUT_DUCKDB_SCRATCH.path),
    REPORT_DUCKDB_MAX_TEMP_SIZE: EnvValue.fromValue(
      SCOUT_DUCKDB_SCRATCH.maxSpill,
    ),
    JWT_SIGNING_SECRET: EnvValue.fromSecretValue({
      secret: Secret.fromSecretName(
        chart,
        "jwt-signing-secret",
        onePasswordItem.name,
      ),
      key: "JWT_SIGNING_SECRET",
    }),
    DISCORD_CLIENT_SECRET: EnvValue.fromSecretValue({
      secret: Secret.fromSecretName(
        chart,
        "discord-client-secret",
        onePasswordItem.name,
      ),
      key: "DISCORD_CLIENT_SECRET",
    }),
    WEB_APP_ORIGIN: EnvValue.fromValue(
      stage === "prod"
        ? "https://scout-for-lol.com"
        : "https://beta.scout-for-lol.com",
    ),
    LLM_HOURLY_TOKEN_BUDGET: EnvValue.fromValue("2000000"),
    LLM_DAILY_TOKEN_BUDGET: EnvValue.fromValue("20000000"),
    // Text inference from this stage's own OpenAI project. Voice has separate
    // names (VOICE_OPENAI_API_KEY*) and a separate project, so the two cannot
    // shadow each other.
    OPENAI_API_KEY: EnvValue.fromSecretValue({
      secret: Secret.fromSecretName(
        chart,
        "openai-api-key-secret",
        onePasswordItem.name,
      ),
      key: "OPENAI_API_KEY",
    }),
    ...llmGatewayEnvVars(
      Secret.fromSecretName(
        chart,
        "scout-llm-gateway-api-key-secret",
        onePasswordItem.name,
      ),
      `scout-${stage}`,
    ),
  };

  // Beta keeps its operator-managed Explore preview allowlist. Production
  // authorizes signed-in users against the bot's live connected-guild set.
  const envVariables =
    stage === "beta"
      ? {
          ...baseEnvVariables,
          // Beta's entire access gate: sign in, and belong to one of these
          // Discord servers. An unset or empty list denies everyone, so this
          // must be present for anyone to reach /app/explore in beta.
          EXPLORE_GUILD_ALLOWLIST: EnvValue.fromValue("1337623164146155593"),
        }
      : baseEnvVariables;

  // Hey Scout's credential and bootstrap surface. Activation itself is the
  // `voice_assistant_enabled` feature flag and lives nowhere here: the backend
  // loads its models lazily on first `/scout join`, so there is no env gate to
  // duplicate the flag's authority. Production omits these because it has no
  // voice credential and is hard-disabled for the flag in code.
  //
  // A Secret volume is updated in a running pod when 1Password populates the
  // key. The lazy loader reads it on every attempt, so the credential handoff
  // needs neither an unschedulable pod nor an imperative restart.
  //
  // Held separately from envVariables because these follow the shard: on a
  // split stage they belong to scout-gateway, which is the process that
  // actually runs `/scout join`.
  const voiceEnvVariables: Record<string, EnvValue> =
    stage === "beta"
      ? {
          VOICE_OPENAI_API_KEY_FILE: EnvValue.fromValue(
            VOICE_OPENAI_API_KEY_FILE,
          ),
          VOICE_ASSETS_DIR: EnvValue.fromValue("/opt/scout/voice"),
          VOICE_KWS_RUNTIME: EnvValue.fromValue("auto"),
        }
      : {};

  const roleEnvVariables: Record<string, EnvValue> = {
    ...envVariables,
    ...((bootstrap?.riotSignOnProvisioned ?? SCOUT_RSO_PROVISIONED[stage])
      ? riotRsoEnv(
          Secret.fromSecretName(chart, "riot-rso-secret", onePasswordItem.name),
        )
      : {}),
    // Machine credential for the operations API (`/api/operations/v1`), which
    // only the application role serves. The backend keeps its digest; the
    // operator it acts as is declared in Scout's source, not here.
    SCOUT_OPERATIONS_TOKEN: EnvValue.fromSecretValue({
      secret: Secret.fromSecretName(
        chart,
        "scout-operations-token-secret",
        onePasswordItem.name,
      ),
      key: "SCOUT_OPERATIONS_TOKEN",
    }),
    ...scoutTemporalMetricsEnv,
    // The application pod's only voice surface: the credential for the Scout
    // Desktop voice-turn route. The assets and wake-word runtime stay on the
    // gateway.
    VOICE_OPENAI_API_KEY_FILE: EnvValue.fromValue(VOICE_OPENAI_API_KEY_FILE),
    SCOUT_RUNTIME_ROLE: EnvValue.fromValue("application"),
  };

  deployment.addContainer(
    withCommonProps({
      image:
        '{{ required `Delivery requires image:scout-for-lol` (get (get (.Values.delivery | default dict) "images" | default dict) "scout-for-lol") }}',
      ports: [
        {
          name: "port-3000",
          number: 3000,
          protocol: Protocol.TCP,
        },
        scoutTemporalMetricsContainerPort,
      ],
      securityContext: {
        ensureNonRoot: false,
        readOnlyRootFilesystem: false,
        seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
      },
      // Keep stage-specific baselines; contain outliers instead of allowing
      // one process to consume the node's shared burst memory.
      resources: {
        cpu: {
          request: cpuRequest,
        },
        memory: {
          request: memoryRequest,
          limit: Size.gibibytes(8),
        },
      },
      ...scoutRuntimeProbes(),
      volumeMounts,
      envVariables: roleEnvVariables,
    }),
  );

  applyZfsVolumeSelinuxRelabeling(deployment, selinuxLevel);

  addAnthropicFederation(deployment, { workload: `scout-${stage}` });
  setRevisionHistoryLimit(deployment);

  // Create Service to expose metrics port
  new Service(chart, `scout-service-${stage}`, {
    metadata: {
      name: `scout-service-${stage}`,
      labels: {
        app: "scout",
        stage: stage,
      },
    },
    selector: deployment,
    ports: [{ name: "metrics", port: 3000 }, scoutTemporalMetricsServicePort],
  });

  // Create ServiceMonitor for Prometheus to scrape Scout metrics
  createServiceMonitor(chart, {
    name: `scout-${stage}`,
    matchLabels: { app: "scout", stage },
  });
  createScoutTemporalMetricsServiceMonitor(chart, `scout-temporal-${stage}`, {
    app: "scout",
    stage,
  });

  // Hosted roles share the stage claim and SELinux level.
  createScoutGatewayDeployment(chart, stage, {
    serviceAccount,
    envVariables: { ...envVariables, ...voiceEnvVariables },
    databaseTrustMount,
    claim: localPathVolume.claim,
    selinuxLevel,
    colocateWith: deployment,
    voiceSecretMount: stage === "beta" ? voiceSecretMount : undefined,
  });
  createScoutActivityWorkerDeployment(chart, stage, {
    serviceAccount,
    envVariables,
    databaseTrustMount,
    claim: localPathVolume.claim,
    selinuxLevel,
    colocateWith: deployment,
  });
}
