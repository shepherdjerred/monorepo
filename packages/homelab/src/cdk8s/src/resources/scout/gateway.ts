import { addAnthropicFederation } from "@shepherdjerred/homelab/cdk8s/src/misc/llm-provider-credentials.ts";
import {
  Deployment,
  DeploymentStrategy,
  EnvValue,
  type IPersistentVolumeClaim,
  type IServiceAccount,
  Service,
  Volume,
  type VolumeMount,
} from "cdk8s-plus-31";
import type { Chart } from "cdk8s";
import { Duration, Size } from "cdk8s";

/**
 * Where report and Explore queries spill once they outgrow DuckDB's memory
 * limit: node-local scratch, sized with headroom over the spill cap so
 * DuckDB's own limit is what a runaway query hits, not an eviction.
 */
export const SCOUT_DUCKDB_SCRATCH = {
  path: "/scratch/duckdb",
  maxSpill: "7GiB",
  sizeLimit: Size.gibibytes(8),
} as const;
import {
  withCommonProps,
  setRevisionHistoryLimit,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import {
  applyZfsVolumeSelinuxRelabeling,
  type ZfsVolumeSelinuxLevel,
} from "@shepherdjerred/homelab/cdk8s/src/misc/selinux.ts";
import { ARGOCD_SYNC_WAVE_ANNOTATION } from "@shepherdjerred/homelab/cdk8s/src/application-release-policy.ts";
import type { Stage } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/scout.ts";
import { scoutAdminRoleContainerBase } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/probes.ts";
import {
  createScoutTemporalMetricsServiceMonitor,
  scoutTemporalMetricsContainerPort,
  scoutTemporalMetricsEnv,
  scoutTemporalMetricsServicePort,
} from "@shepherdjerred/homelab/cdk8s/src/resources/scout/temporal-metrics.ts";

/** Gateway's measured p95 working set (7d, 2026-10-31) is 365-392Mi across stages. */
const SCOUT_GATEWAY_MEMORY_REQUEST = Size.mebibytes(416);

/** Pod label every gateway-role resource selects on. */
export const SCOUT_GATEWAY_APP_LABEL = "scout-gateway";

/** Dedicated gateway follows the application in the existing release order. */
export const SCOUT_GATEWAY_SYNC_WAVE = "1";

/**
 * The role label, so a metrics series or a NetworkPolicy can name the runtime
 * role rather than re-deriving it from the workload name. The value is the
 * `SCOUT_RUNTIME_ROLE` string from the backend's capability table, not a
 * homelab-local synonym.
 */
export const SCOUT_RUNTIME_ROLE_LABEL = "scout-runtime-role";

export type ScoutGatewayDeploymentOptions = {
  readonly serviceAccount: IServiceAccount;
  /**
   * The application role's environment, verbatim.
   *
   * Deliberately not trimmed per role. `backend/src/configuration.ts` parses
   * env at module scope with no role awareness — `DISCORD_TOKEN` and
   * `RIOT_API_KEY` are both `getRequiredEnvVar`, so a gateway pod handed only
   * "the credentials the gateway uses" would fail config parsing before any
   * role logic ran. Scoping credentials per role is a backend change, not a
   * manifest change.
   */
  readonly envVariables: Record<string, EnvValue>;
  readonly databaseTrustMount: VolumeMount;
  /**
   * The application role's report-lake claim. Mounted read-only here — see
   * {@link createScoutGatewayDeployment}.
   */
  readonly claim: IPersistentVolumeClaim;
  readonly selinuxLevel: ZfsVolumeSelinuxLevel;
  /**
   * The application role's Deployment, which this pod is required to schedule
   * onto the same node as. See {@link createScoutGatewayDeployment}.
   */
  readonly colocateWith: Deployment;
  /**
   * Hey Scout's OpenAI credential mount, when the stage has one.
   *
   * Voice belongs to this role: the capability table gives `voiceAssistant` and
   * `voiceStateAccess` to `combined` and `gateway` only, because the subsystem
   * reads an active voice connection's audio. This is the pod that runs
   * `/scout join`, so it is the pod that needs the credential — carrying it on
   * the application pod instead would leave `VOICE_OPENAI_API_KEY_FILE` pointing at a
   * path that does not exist here.
   */
  readonly voiceSecretMount?: {
    readonly path: string;
    readonly volume: Volume;
  };
};

/**
 * The `gateway` runtime role: the Discord shard, its commands and guild
 * lifecycle, and the Hey Scout voice assistant.
 *
 * ## Why this mounts the report lake, read-only
 *
 * The capability table gives `gateway` `reportLakeAccess: true`. That is not
 * incidental: `/scout ask` and the Dare commands run the Explore agent in the
 * process that received the interaction, which is a synchronous DuckDB read on
 * this pod. `runtime/plan.ts` therefore puts the `report-lake` boot step in
 * this role's plan, and because the role does not fold, `runtime/subsystems.ts`
 * resolves it to `assertPublishedReportLake({ onUnpublished: "refuse" })` — an
 * unmounted lake is a refusal to start, not a degraded mode. A gateway
 * Deployment without this volume is a crash loop.
 *
 * Sharing the volume is sound specifically because of what this role does NOT
 * do. Its gateway Temporal worker only answers queue probes. It does not fold
 * the lake, so it never writes a staging directory and never moves the
 * `CURRENT` pointer. That
 * leaves exactly one publisher — the `application` role — and N readers, which
 * is what an atomic build-pointer layout is for. The container's read-only
 * `/data` mount is the enforcement rather than the assumption.
 *
 * Read-only access is verified, not assumed. The role's two lake paths
 * are the boot gate (`report-lake/paths.ts#readCurrentBuildDir` — a pointer
 * read, a `readdir`, no writes) and Explore queries
 * (`reports/duckdb/lake.ts`, which only builds `read_parquet` sources against
 * an in-memory DuckDB instance). The only function in that module that creates
 * anything, `ensureLakeScaffold`, is reached solely from `report-lake/
 * compactor.ts` (the fold) and `report-lake/staging.ts` (ingest) — the two
 * paths this role does not run.
 *
 * `activity-worker` differs: it writes ingest staging data, so its container
 * mounts the same claim read-write. The report lake's generation bundles keep
 * those writes separate from the application's fold and publish operation.
 *
 * ## How two pods share one ReadWriteOnce ZFS volume
 *
 * ReadWriteOnce alone does not make the claim shareable. OpenEBS ZFS LocalPV
 * mounts a volume's dataset once per node and refuses a second mount
 * (`verifyMount: device already mounted`) unless the volume's
 * `ZFSVolume.spec.shared` is `yes`. The StorageClass sets that default for new
 * volumes; a volume created or imported before the default applied has to be
 * patched — see the wiki how-to "Share a ZFS volume between pods".
 *
 * Even when shared, OpenZFS on Linux returns EBUSY for a second mount of a
 * mounted dataset whose ro/rw flag differs (`zpl_super.c`). A read-only claim
 * would ask CSI for an `ro` mount beside the application pod's `rw` one, so the
 * claim here is read-write at the pod level and `readOnly` sits on the
 * container's `/data` volumeMount instead. The container runtime turns that
 * into a read-only bind mount, so this container still cannot write the lake.
 *
 * ## Why it is required onto the application pod's node
 *
 * A ZFS LocalPV dataset exists on one node's pool, so both pods must run on
 * that node to mount it. The taint on `liskov` happens to force both pods onto
 * `torvalds` today, but that is the cluster being single-node for this
 * workload, not a guarantee. A required podAffinity onto the application
 * Deployment makes the co-location the scheduler's constraint, so the pair
 * cannot be silently split apart by a future node — the gateway stays Pending
 * instead of failing to mount.
 */
export function createScoutGatewayDeployment(
  chart: Chart,
  stage: Stage,
  options: ScoutGatewayDeploymentOptions,
) {
  const deployment = new Deployment(chart, "scout-gateway", {
    replicas: 1,
    // One Discord identity per token. Recreate keeps the old shard fully
    // terminated before the replacement logs in; a rolling update would put
    // two sessions on one token.
    strategy: DeploymentStrategy.recreate(),
    progressDeadline: Duration.seconds(2400),
    terminationGracePeriod: Duration.seconds(45),
    serviceAccount: options.serviceAccount,
    securityContext: {},
    podMetadata: {
      labels: {
        app: SCOUT_GATEWAY_APP_LABEL,
        [SCOUT_RUNTIME_ROLE_LABEL]: "gateway",
      },
    },
    metadata: {
      annotations: {
        "ignore-check.kube-linter.io/run-as-non-root":
          "Scout requires flexible user permissions",
        "ignore-check.kube-linter.io/no-read-only-root-fs":
          "Scout requires a writable filesystem for its runtime scratch space",
        // One Discord identity, enforced by the sync rather than by an operator
        // running the cutover in the right order.
        //
        // Whatever starts the sync — release-root's exact-revision child sync
        // or an operator — ArgoCD would otherwise be free to create this pod
        // while the old combined pod still holds the shard: two sessions on
        // one token, which Discord resolves by dropping one and which reads as
        // a flapping bot.
        // Everything else in this chart sits in the default wave 0, including
        // the backend Deployment whose Recreate rollout terminates the combined
        // pod and brings up the `application` pod. ArgoCD starts a wave only
        // once every resource in the previous wave reports Healthy, so putting
        // this Deployment in wave 1 makes "the shard has been handed over" a
        // precondition of it existing at all.
        //
        // The gateway's Service, ServiceMonitor and NetworkPolicy deliberately
        // stay in wave 0: the policy governing this pod should exist before the
        // pod does. Hosted stages cannot return to `combined`: the backend
        // refuses that role outside development.
        [ARGOCD_SYNC_WAVE_ANNOTATION]: SCOUT_GATEWAY_SYNC_WAVE,
      },
    },
  });

  // Required (not preferred) podAffinity on the hostname topology: the shared
  // ZFS LocalPV dataset is only mountable by pods on the node that holds it.
  deployment.scheduling.colocate(options.colocateWith);

  deployment.addContainer(
    withCommonProps({
      // No Temporal activity workers, no lake fold and no report rendering,
      // but this is the pod that loads the Hey Scout voice runtime (three
      // sherpa int8 graphs, silero VAD and the openWakeWord cascade) and runs
      // in-process Explore queries. The 416Mi request covers its measured p95
      // resident baseline (7d, 2026-10-31); voice graphs and DuckDB's 3GB
      // query budget use shared burst
      // memory within the existing 8Gi limit. Reserving those independent peaks
      // at idle prevents other interactive services from scheduling.
      // Identical probe paths to the application role. `httpSurface: "admin"`
      // serves /ping, /livez, /healthz and /metrics on the same port 3000 as
      // the full server (backend src/http/admin-server.ts) — the surface that
      // is missing here is the product's, not the operator's.
      ...scoutAdminRoleContainerBase(SCOUT_GATEWAY_MEMORY_REQUEST),
      ports: [
        ...scoutAdminRoleContainerBase(SCOUT_GATEWAY_MEMORY_REQUEST).ports,
        scoutTemporalMetricsContainerPort,
      ],
      volumeMounts: [
        options.databaseTrustMount,
        {
          path: "/data",
          // The pod-level claim is read-write on purpose: ZFS refuses to mount
          // a dataset that is already mounted with the opposite ro/rw flag, so
          // a read-only claim cannot share the application pod's mount.
          // Read-only is enforced here, as a read-only bind into the container.
          volume: Volume.fromPersistentVolumeClaim(
            chart,
            "scout-gateway-volume",
            options.claim,
          ),
          readOnly: true,
        },
        {
          path: SCOUT_DUCKDB_SCRATCH.path,
          volume: Volume.fromEmptyDir(
            chart,
            "scout-gateway-duckdb-scratch",
            "duckdb-scratch",
            { sizeLimit: SCOUT_DUCKDB_SCRATCH.sizeLimit },
          ),
        },
        ...(options.voiceSecretMount === undefined
          ? []
          : [options.voiceSecretMount]),
      ],
      envVariables: {
        ...options.envVariables,
        ...scoutTemporalMetricsEnv,
        SCOUT_RUNTIME_ROLE: EnvValue.fromValue("gateway"),
      },
    }),
  );

  // Must match the application pod's level exactly: the MCS categories are how
  // the shared ZFS volume's files are labelled, so a different level here
  // would relabel the lake out from under the publisher.
  applyZfsVolumeSelinuxRelabeling(deployment, options.selinuxLevel);

  // Discord commands run model calls on this role too, with the same stage
  // identity as the application pod: the federation rule trusts every service
  // account in the namespace.
  addAnthropicFederation(deployment, { workload: `scout-${stage}` });
  setRevisionHistoryLimit(deployment);

  new Service(chart, `scout-gateway-service-${stage}`, {
    metadata: {
      name: `scout-gateway-service-${stage}`,
      labels: {
        app: SCOUT_GATEWAY_APP_LABEL,
        stage,
      },
    },
    selector: deployment,
    ports: [{ name: "metrics", port: 3000 }, scoutTemporalMetricsServicePort],
  });

  createServiceMonitor(chart, {
    name: `scout-gateway-${stage}`,
    matchLabels: { app: SCOUT_GATEWAY_APP_LABEL, stage },
  });
  createScoutTemporalMetricsServiceMonitor(
    chart,
    `scout-gateway-temporal-${stage}`,
    { app: SCOUT_GATEWAY_APP_LABEL, stage },
  );

  return deployment;
}
