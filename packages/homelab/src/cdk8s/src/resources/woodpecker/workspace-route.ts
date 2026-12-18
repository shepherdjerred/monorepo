import { ApiObject, type Chart } from "cdk8s";
import {
  ARGOCD_SYNC_WAVE_ANNOTATION,
  APPLICATION_SYNC_WAVES,
} from "@shepherdjerred/homelab/cdk8s/src/application-release-policy.ts";
import {
  CI_RAM_WORKSPACE_STORAGE_CLASS,
  CI_RAM_WORKSPACE_VOLUME_SIZE,
  CI_WORKSPACE_STORAGE_CLASS,
  CI_WORKSPACE_VOLUME_SIZE,
} from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import {
  CI_RAM_GOLDEN_SNAPSHOT_PREFIX,
  CI_WORKSPACE_GOLDEN_CONFIG_MAP,
  CI_WORKSPACE_GOLDEN_SNAPSHOT_PREFIX,
} from "./workspace-clone-policy.ts";

const GIB = 1024 ** 3;

/**
 * The routing decision for new RAM workspace claims. The `ci-ram-pool`
 * DaemonSet's publisher is its only writer; the routing policy reads it.
 */
export const CI_WORKSPACE_ROUTE_CONFIG_MAP = "ci-workspace-route";
/** Names the RAM golden snapshot and the pool generation it was taken on; Temporal owns it. */
export const CI_RAM_GOLDEN_CONFIG_MAP = "ci-workspace-golden-ram";
/** Every routed claim carries its route: `ram`, or `nvme-degraded` with a reason. */
export const CI_WORKSPACE_ROUTE_LABEL = "ci.sjer.red/workspace-route";
/**
 * The route state each claim was decided in: ready, full, seeding, absent, or
 * unpublished when the route ConfigMap was missing or incomplete.
 */
export const CI_WORKSPACE_ROUTE_STATE_LABEL =
  "ci.sjer.red/workspace-route-state";
export const UNPUBLISHED_ROUTE_STATE = "unpublished";
export const CI_WORKSPACE_ROUTE_REASON_ANNOTATION =
  "ci.sjer.red/workspace-route-reason";
/**
 * Marks an operator's canary claim. The production binding skips it, so the
 * canary is routed only by a binding and route ConfigMap the operator controls
 * (liskov README, "Verify after deploying").
 */
export const CI_WORKSPACE_ROUTE_CANARY_LABEL =
  "ci.sjer.red/workspace-route-canary";
/** The route ConfigMap's state, as a label kube-state-metrics can export. */
export const CI_RAM_WORKSPACE_STATE_LABEL = "ci.sjer.red/ram-workspace-state";
export const RAM_ROUTE = "ram";
export const DEGRADED_ROUTE = "nvme-degraded";
/**
 * The free space the pool must have for a new RAM workspace: its 12Gi quota
 * plus a 2 GiB margin. Below it the publisher reports `full` and new claims go
 * to NVMe, so a second large verify lands on NVMe once the first has grown.
 */
export const CI_RAM_ADMISSION_FREE_BYTES = (12 + 2) * GIB;
/**
 * The pool container writes `<health> <guid> <available bytes> <epoch
 * seconds> <resident bytes> <allocated bytes>` here.
 */
export const CI_RAM_POOL_STATUS_DIR = "/run/ci-ram-pool";
export const CI_RAM_POOL_STATUS_PATH = `${CI_RAM_POOL_STATUS_DIR}/status`;
/** A status older than this means the pool container is not watching the pool. */
export const CI_RAM_POOL_STATUS_MAX_AGE_SECONDS = 60;
const PUBLISH_INTERVAL_SECONDS = 15;
/**
 * The publisher writes the epoch second of its last successful publish here;
 * its liveness probe restarts it once that is this old.
 */
export const CI_RAM_ROUTE_HEARTBEAT_PATH = "/tmp/heartbeat";
export const CI_RAM_ROUTE_HEARTBEAT_MAX_AGE_SECONDS = 60;
/** Bounds every API call, so a hung connection cannot stall the publisher. */
const KUBECTL_REQUEST_TIMEOUT = "10s";

/** Where a pod's own API client finds the CI scripts' kubectl credentials. */
type ApiClientPaths = {
  /** kubectl's discovery cache; the scripts' root filesystems are read-only. */
  readonly cacheDir: string;
  /** The kubeconfig the script writes before its first API call. */
  readonly kubeconfigPath: string;
  /** The mounted ServiceAccount token and cluster CA. */
  readonly serviceAccountDir: string;
};

const PRODUCTION_API_CLIENT: ApiClientPaths = {
  cacheDir: "/tmp/kube-cache",
  kubeconfigPath: "/tmp/kubeconfig",
  serviceAccountDir: "/var/run/secrets/kubernetes.io/serviceaccount",
};

/**
 * Defines `api`: kubectl against the pod's own ServiceAccount, every call
 * bounded by `KUBECTL_REQUEST_TIMEOUT`.
 *
 * kubectl uses the in-cluster configuration only while no client flag
 * overrides it, and `--request-timeout` is such an override: without a
 * kubeconfig, a bounded call dials localhost:8080 instead of the API server.
 * So the script first writes the in-cluster server, CA and token file as an
 * explicit kubeconfig. client-go rereads a rotated `tokenFile`.
 */
function apiClient(paths: ApiClientPaths): string {
  return `
api_host="$KUBERNETES_SERVICE_HOST"
if [[ "$api_host" == *:* ]]; then api_host="[$api_host]"; fi
cat > "${paths.kubeconfigPath}" <<KUBECONFIG
apiVersion: v1
kind: Config
clusters:
  - name: in-cluster
    cluster:
      server: https://$api_host:$KUBERNETES_SERVICE_PORT
      certificate-authority: ${paths.serviceAccountDir}/ca.crt
users:
  - name: service-account
    user:
      tokenFile: ${paths.serviceAccountDir}/token
contexts:
  - name: in-cluster
    context:
      cluster: in-cluster
      user: service-account
current-context: in-cluster
KUBECONFIG

api() {
  kubectl --kubeconfig="${paths.kubeconfigPath}" --cache-dir="${paths.cacheDir}" --request-timeout=${KUBECTL_REQUEST_TIMEOUT} "$@"
}`.trim();
}

type PublisherPaths = ApiClientPaths & {
  readonly statusPath: string;
  readonly bootIdPath: string;
  readonly heartbeatPath: string;
  /** Publish once and exit, for tests. */
  readonly once: boolean;
};

/**
 * A bash test that `snapshot` names an NVMe golden snapshot of the NVMe
 * workspace size, never a RAM one: the only snapshot a degraded claim clones.
 */
const nvmeGoldenTest = (snapshot: string, size: string) =>
  `[[ "$${snapshot}" == ${CI_WORKSPACE_GOLDEN_SNAPSHOT_PREFIX}* && "$${snapshot}" != ${CI_RAM_GOLDEN_SNAPSHOT_PREFIX}* && "$${size}" == "${CI_WORKSPACE_VOLUME_SIZE}" ]]`;

const PRODUCTION_PATHS: PublisherPaths = {
  ...PRODUCTION_API_CLIENT,
  statusPath: CI_RAM_POOL_STATUS_PATH,
  bootIdPath: "/proc/sys/kernel/random/boot_id",
  heartbeatPath: CI_RAM_ROUTE_HEARTBEAT_PATH,
  once: false,
};

/**
 * Decides where new RAM workspace claims go and publishes it as the route
 * ConfigMap, every 15 seconds.
 *
 * - `absent`: the pool's status is missing or stale, or the pool is not ONLINE.
 * - `seeding`: the pool is up but has no golden workspace taken on this pool
 *   generation (after a reboot the old one is gone with the pool).
 * - `full`: less free space than a new workspace's quota plus margin, or the
 *   pool's tmpfs already holds its whole memory reservation
 *   (`residentBudgetBytes`). ZFS free space alone misses freed blocks autotrim
 *   has not returned yet, which still hold memory; the tmpfs's used pages are
 *   what liskov carries, so admission stops there before the pool grows past
 *   its reservation by more than the workspaces already on it.
 * - `ready`: new claims clone the RAM golden workspace.
 *
 * Anything but `ready` routes new claims to the NVMe workspace class with the
 * NVMe golden snapshot: an explicit, labelled degraded mode, never a silent one.
 *
 * Every publish also writes `publishedAt`, so the ConfigMap's resourceVersion
 * changes every 15 seconds even on an idle pool and `CIRamRouteStale` can tell
 * a stopped publisher from a quiet one, and records a heartbeat for the
 * container's liveness probe. `residentBytes` and `allocBytes` are
 * informational: Temporal's CI maintenance coordinator trims the pool when
 * resident memory runs ahead of ZFS's allocated bytes.
 */
export function workspaceRoutePublisherScript(
  residentBudgetBytes: number,
  paths: PublisherPaths = PRODUCTION_PATHS,
): string {
  if (!Number.isSafeInteger(residentBudgetBytes) || residentBudgetBytes <= 0)
    throw new Error(
      `The RAM pool's resident budget must be a positive whole number of bytes: ${String(residentBudgetBytes)}`,
    );
  return `
set -euo pipefail

NS="${WOODPECKER_CI_NAMESPACE}"
NEED=${String(CI_RAM_ADMISSION_FREE_BYTES)}
BUDGET=${String(residentBudgetBytes)}
MAX_AGE=${String(CI_RAM_POOL_STATUS_MAX_AGE_SECONDS)}

${apiClient(paths)}

configmap() {
  api -n "$NS" get configmap "$1" --ignore-not-found -o "jsonpath=$2"
}

publish() {
  local now boot health="" guid="" free="" stamp="" resident="" alloc="" state reason class size snapshot route
  local nvme nvme_snapshot="" nvme_size="" ram ram_snapshot="" ram_size="" ram_guid=""
  now="$(date +%s)"
  boot="$(cat "${paths.bootIdPath}")"
  if [[ -r "${paths.statusPath}" ]]; then
    read -r health guid free stamp resident alloc < "${paths.statusPath}"
  fi
  # Separate assignments, so an API error stops the publisher instead of
  # reading as an absent golden workspace.
  nvme="$(configmap ${CI_WORKSPACE_GOLDEN_CONFIG_MAP} '{.data.snapshot} {.data.restoreSize}')"
  ram="$(configmap ${CI_RAM_GOLDEN_CONFIG_MAP} '{.data.snapshot} {.data.restoreSize} {.data.poolGuid}')"
  read -r nvme_snapshot nvme_size <<< "$nvme"
  read -r ram_snapshot ram_size ram_guid <<< "$ram"

  if [[ -z "$stamp" ]] || (( now - stamp > MAX_AGE )); then
    state="absent"
    reason="the RAM pool status is missing or older than \${MAX_AGE}s"
  elif [[ "$health" != "ONLINE" ]]; then
    state="absent"
    reason="the RAM pool is $health"
  elif [[ ! "$resident" =~ ^[0-9]+$ ]]; then
    state="absent"
    reason="the RAM pool status has no resident memory reading"
  elif [[ ! "$alloc" =~ ^[0-9]+$ ]]; then
    state="absent"
    reason="the RAM pool status has no allocated bytes reading"
  elif [[ -z "$ram_snapshot" || "$ram_snapshot" != ${CI_RAM_GOLDEN_SNAPSHOT_PREFIX}* || "$ram_size" != "${CI_RAM_WORKSPACE_VOLUME_SIZE}" || "$ram_guid" != "$guid" ]]; then
    state="seeding"
    reason="the RAM pool $guid has no golden workspace yet"
  elif (( free < NEED )); then
    state="full"
    reason="the RAM pool has $free bytes free, under the $NEED a new workspace needs"
  elif (( resident >= BUDGET )); then
    state="full"
    reason="the RAM pool's tmpfs holds $resident bytes, at or above its $BUDGET-byte memory reservation"
  else
    state="ready"
    reason="the RAM pool has $free bytes free and holds $resident bytes of memory"
  fi

  if [[ "$state" == "ready" ]]; then
    class="${CI_RAM_WORKSPACE_STORAGE_CLASS}"
    size="${CI_RAM_WORKSPACE_VOLUME_SIZE}"
    snapshot="$ram_snapshot"
    route="${RAM_ROUTE}"
  else
    class="${CI_WORKSPACE_STORAGE_CLASS}"
    size="${CI_WORKSPACE_VOLUME_SIZE}"
    snapshot=""
    if ${nvmeGoldenTest("nvme_snapshot", "nvme_size")}; then
      snapshot="$nvme_snapshot"
    fi
    route="${DEGRADED_ROUTE}"
  fi

  api apply --server-side --field-manager=ci-ram-pool --force-conflicts -f - <<EOF
apiVersion: v1
kind: ConfigMap
metadata:
  name: ${CI_WORKSPACE_ROUTE_CONFIG_MAP}
  namespace: $NS
  labels:
    ${CI_RAM_WORKSPACE_STATE_LABEL}: "$state"
data:
  state: "$state"
  reason: "$reason"
  route: "$route"
  storageClassName: "$class"
  storage: "$size"
  snapshot: "$snapshot"
  poolGuid: "$guid"
  freeBytes: "$free"
  residentBytes: "$resident"
  allocBytes: "$alloc"
  bootId: "$boot"
  publishedAt: "$now"
EOF
  printf '%s\n' "$now" > "${paths.heartbeatPath}"
  echo "route $route: $reason"
}

${
  paths.once
    ? "publish"
    : `while true; do
  publish
  sleep ${String(PUBLISH_INTERVAL_SECONDS)}
done`
}
`.trim();
}

type BootGatePaths = ApiClientPaths & {
  readonly bootIdPath: string;
  readonly intervalSeconds: number;
};

const PRODUCTION_BOOT_GATE: BootGatePaths = {
  ...PRODUCTION_API_CLIENT,
  bootIdPath: PRODUCTION_PATHS.bootIdPath,
  intervalSeconds: 5,
};

/** Why a boot gate degraded the route; degraded claims carry it. */
export const BOOT_GATE_DEGRADED_REASON =
  "the RAM pool route publisher has not published since this boot, so a RAM workspace agent boot gate degraded the route";

/**
 * Starts a RAM workspace agent on a route for the node's current boot, without
 * ever waiting on the RAM pool's own pod.
 *
 * The route ConfigMap outlives a reboot, but the RAM pool, its golden snapshot
 * and every claim on it do not: a `ready` route from the previous boot would
 * send new claims to a snapshot that no longer exists. The publisher records
 * the node's boot ID with every decision, so the gate:
 *
 * - starts the agent when the route is for this boot;
 * - starts the agent when there is no route at all, which the routing policy
 *   already treats as degraded (every claim goes to NVMe);
 * - otherwise degrades the route in place, `absent` for this boot with the
 *   NVMe golden, and starts the agent. The patch carries the resourceVersion
 *   it read, so it never overwrites a route the publisher wrote in between; on
 *   that conflict the gate reads again. The publisher's next server-side apply
 *   takes the route back.
 *
 * A pool pod that cannot start (Pending on memory, an image pull, a failed
 * mount) therefore leaves RAM work on NVMe instead of stopping it, while
 * `CIRamPoolUnavailable` and `CIRamRouteStale` stay loud. Every API call is
 * bounded, and any other API error exits non-zero, so a broken grant shows as
 * a failing init container rather than a silent wait.
 */
export function workspaceRouteBootGateScript(
  paths: BootGatePaths = PRODUCTION_BOOT_GATE,
): string {
  const degraded = {
    state: "absent",
    reason: BOOT_GATE_DEGRADED_REASON,
    route: DEGRADED_ROUTE,
    storageClassName: CI_WORKSPACE_STORAGE_CLASS,
    storage: CI_WORKSPACE_VOLUME_SIZE,
    poolGuid: "",
    freeBytes: "",
    residentBytes: "",
    allocBytes: "",
  };
  const fixed = Object.entries(degraded)
    .map(([key, value]) => `"${key}":"${value}"`)
    .join(",");
  return `
set -euo pipefail

NS="${WOODPECKER_CI_NAMESPACE}"
ROUTE="${CI_WORKSPACE_ROUTE_CONFIG_MAP}"

${apiClient(paths)}

kc() {
  api -n "$NS" "$@"
}

boot="$(cat "${paths.bootIdPath}")"
while true; do
  route="$(kc get configmap "$ROUTE" --ignore-not-found -o 'jsonpath={.metadata.resourceVersion} {.data.bootId}')"
  version="" published=""
  read -r version published <<< "$route"
  if [[ -z "$version" ]]; then
    echo "$ROUTE does not exist yet, so the routing policy sends every claim to NVMe; starting the agent"
    exit 0
  fi
  if [[ "$published" == "$boot" ]]; then
    echo "the workspace route is published for this boot ($boot); starting the agent"
    exit 0
  fi
  echo "$ROUTE was published for boot \${published:-none}, but this node booted as $boot; degrading it to NVMe for this boot"
  nvme="$(kc get configmap ${CI_WORKSPACE_GOLDEN_CONFIG_MAP} --ignore-not-found -o 'jsonpath={.data.snapshot} {.data.restoreSize}')"
  nvme_snapshot="" nvme_size=""
  read -r nvme_snapshot nvme_size <<< "$nvme"
  snapshot=""
  if ${nvmeGoldenTest("nvme_snapshot", "nvme_size")}; then
    snapshot="$nvme_snapshot"
  fi
  patch="$(printf '{"metadata":{"resourceVersion":"%s","labels":{"${CI_RAM_WORKSPACE_STATE_LABEL}":"absent"}},"data":{${fixed},"snapshot":"%s","bootId":"%s","publishedAt":"%s"}}' "$version" "$snapshot" "$boot" "$(date +%s)")"
  if result="$(kc patch configmap "$ROUTE" --type merge -p "$patch" 2>&1)"; then
    echo "$result"
    echo "degraded the workspace route to NVMe for this boot ($boot); starting the agent"
    exit 0
  fi
  if [[ "$result" != *"the object has been modified"* ]]; then
    echo "$result" >&2
    exit 1
  fi
  echo "$ROUTE changed while it was being degraded; reading it again"
  sleep ${String(paths.intervalSeconds)}
done
`.trim();
}

const SNAPSHOT_GROUP = "snapshot.storage.k8s.io";
const MUTATION = "woodpecker-workspace-route.sjer.red";
const GUARD = "woodpecker-workspace-route-guard.sjer.red";
const claimRules = {
  namespaceSelector: {
    matchLabels: { "kubernetes.io/metadata.name": WOODPECKER_CI_NAMESPACE },
  },
  resourceRules: [
    {
      apiGroups: [""],
      apiVersions: ["v1"],
      operations: ["CREATE"],
      resources: ["persistentvolumeclaims"],
    },
  ],
};
const ramClaim = `has(object.spec.storageClassName) && object.spec.storageClassName == '${CI_RAM_WORKSPACE_STORAGE_CLASS}'`;
const sourced = "has(object.spec.dataSource) || has(object.spec.dataSourceRef)";
const metadata = (name: string, wave: string) => ({
  name,
  annotations: { [ARGOCD_SYNC_WAVE_ANNOTATION]: wave },
});
const jsonPointer = (key: string) =>
  key.replaceAll("~", "~0").replaceAll("/", "~1");
type SourceField = "dataSource" | "dataSourceRef";
const source = (field: SourceField) =>
  `JSONPatch{op: 'add', path: '/spec/${field}', value: Object.spec.${field}{apiGroup: '${SNAPSHOT_GROUP}', kind: 'VolumeSnapshot', name: variables.snapshot}}`;
const ramSource = (field: SourceField) =>
  `has(object.spec.${field}) && has(object.spec.${field}.apiGroup) && object.spec.${field}.apiGroup == '${SNAPSHOT_GROUP}' && object.spec.${field}.kind == 'VolumeSnapshot' && object.spec.${field}.name.startsWith('${CI_RAM_GOLDEN_SNAPSHOT_PREFIX}')`;
const metadataEntry = (
  map: "labels" | "annotations",
  key: string,
  value: string,
) =>
  `has(object.metadata.${map}) ? JSONPatch{op: 'add', path: '/metadata/${map}/${jsonPointer(key)}', value: ${value}} : JSONPatch{op: 'add', path: '/metadata/${map}', value: {'${key}': ${value}}}`;

/** Adds every label at once, creating the map when the claim has none. */
const labelEntries = (entries: readonly (readonly [string, string])[]) =>
  `has(object.metadata.labels) ? [${entries.map(([key, value]) => `JSONPatch{op: 'add', path: '/metadata/labels/${jsonPointer(key)}', value: ${value}}`).join(", ")}] : [JSONPatch{op: 'add', path: '/metadata/labels', value: {${entries.map(([key, value]) => `'${key}': ${value}`).join(", ")}}}]`;

/** The CEL that decides each claim's route from the published ConfigMap. */
export const WORKSPACE_ROUTE_VARIABLES = [
  {
    name: "valid",
    expression:
      "params != null && has(params.data) && ['state', 'reason', 'route', 'storageClassName', 'storage', 'snapshot'].all(k, k in params.data)",
  },
  {
    name: "ram",
    expression: `variables.valid && params.data['state'] == 'ready' && params.data['route'] == '${RAM_ROUTE}' && params.data['storageClassName'] == '${CI_RAM_WORKSPACE_STORAGE_CLASS}' && params.data['storage'] == '${CI_RAM_WORKSPACE_VOLUME_SIZE}' && params.data['snapshot'].startsWith('${CI_RAM_GOLDEN_SNAPSHOT_PREFIX}')`,
  },
  {
    name: "nvmeSnapshot",
    expression: `variables.valid && params.data['snapshot'].startsWith('${CI_WORKSPACE_GOLDEN_SNAPSHOT_PREFIX}') && !params.data['snapshot'].startsWith('${CI_RAM_GOLDEN_SNAPSHOT_PREFIX}')`,
  },
  {
    name: "snapshot",
    expression:
      "variables.ram || variables.nvmeSnapshot ? params.data['snapshot'] : ''",
  },
  {
    name: "reason",
    expression:
      "variables.valid ? params.data['state'] + ': ' + params.data['reason'] : 'the workspace route ConfigMap is missing or incomplete'",
  },
  {
    // Typed as a string: ConfigMap data reads as dyn, and the label map that
    // carries it beside the route label must have one value type to compile.
    name: "routeState",
    expression: `variables.valid ? string(params.data['state']) : '${UNPUBLISHED_ROUTE_STATE}'`,
  },
] as const;

/**
 * Routes every new RAM workspace claim, in one mutation, so no ordering with
 * the NVMe clone policy matters:
 *
 * - route `ready`: the claim stays on `ci-workspace-ram` and clones the RAM
 *   golden snapshot, labelled `ram`;
 * - anything else: the claim becomes an ordinary `ci-workspace` claim of the
 *   workspace size, cloned from the NVMe golden snapshot the route names,
 *   labelled `nvme-degraded` with the reason.
 *
 * The NVMe clone policy only gives unsourced `ci-workspace` claims a source,
 * and a claim this policy routes is already a RAM claim (which it ignores) or
 * already sourced. A missing route ConfigMap degrades too.
 */
export function createWorkspaceRoutePolicy(chart: Chart): void {
  const mutations = [
    `(variables.ram ? [] : [JSONPatch{op: 'replace', path: '/spec/storageClassName', value: '${CI_WORKSPACE_STORAGE_CLASS}'}, JSONPatch{op: 'replace', path: '/spec/resources/requests/storage', value: '${CI_WORKSPACE_VOLUME_SIZE}'}])`,
    `(variables.snapshot == '' ? [] : [${source("dataSource")}, ${source("dataSourceRef")}])`,
    `(${labelEntries([
      [
        CI_WORKSPACE_ROUTE_LABEL,
        `variables.ram ? '${RAM_ROUTE}' : '${DEGRADED_ROUTE}'`,
      ],
      [CI_WORKSPACE_ROUTE_STATE_LABEL, "variables.routeState"],
    ])})`,
    `(variables.ram ? [] : [${metadataEntry("annotations", CI_WORKSPACE_ROUTE_REASON_ANNOTATION, "variables.reason")}])`,
  ].join(" + ");
  new ApiObject(chart, "workspace-route-mutation", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "MutatingAdmissionPolicy",
    metadata: metadata(MUTATION, APPLICATION_SYNC_WAVES.admissionPolicy),
    spec: {
      failurePolicy: "Fail",
      reinvocationPolicy: "Never",
      paramKind: { apiVersion: "v1", kind: "ConfigMap" },
      matchConstraints: claimRules,
      matchConditions: [
        { name: "ram-workspace-claim", expression: ramClaim },
        { name: "no-source", expression: `!(${sourced})` },
      ],
      variables: WORKSPACE_ROUTE_VARIABLES,
      mutations: [
        { patchType: "JSONPatch", jsonPatch: { expression: mutations } },
      ],
    },
  });
  new ApiObject(chart, "workspace-route-mutation-binding", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "MutatingAdmissionPolicyBinding",
    metadata: metadata(MUTATION, APPLICATION_SYNC_WAVES.admissionBinding),
    spec: {
      policyName: MUTATION,
      paramRef: {
        name: CI_WORKSPACE_ROUTE_CONFIG_MAP,
        namespace: WOODPECKER_CI_NAMESPACE,
        parameterNotFoundAction: "Allow",
      },
      // A canary claim is routed by the operator's own binding and route
      // ConfigMap instead (liskov README, "Verify after deploying").
      matchResources: {
        objectSelector: {
          matchExpressions: [
            { key: CI_WORKSPACE_ROUTE_CANARY_LABEL, operator: "DoesNotExist" },
          ],
        },
      },
    },
  });

  new ApiObject(chart, "workspace-route-guard", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicy",
    metadata: metadata(GUARD, APPLICATION_SYNC_WAVES.admissionPolicy),
    spec: {
      failurePolicy: "Fail",
      matchConstraints: claimRules,
      matchConditions: [{ name: "ram-workspace-claim", expression: ramClaim }],
      validations: [
        {
          expression: `${ramSource("dataSource")} && ${ramSource("dataSourceRef")}`,
          message:
            "A RAM workspace claim must clone a RAM golden workspace snapshot",
          reason: "Forbidden",
        },
        {
          expression: `has(object.spec.resources) && has(object.spec.resources.requests) && 'storage' in object.spec.resources.requests && quantity(object.spec.resources.requests['storage']).compareTo(quantity('${CI_RAM_WORKSPACE_VOLUME_SIZE}')) == 0`,
          message: `A RAM workspace claim must request exactly ${CI_RAM_WORKSPACE_VOLUME_SIZE}`,
          reason: "Forbidden",
        },
        {
          expression: `has(object.metadata.labels) && '${CI_WORKSPACE_ROUTE_LABEL}' in object.metadata.labels && object.metadata.labels['${CI_WORKSPACE_ROUTE_LABEL}'] == '${RAM_ROUTE}'`,
          message: "A RAM workspace claim must carry the ram route label",
          reason: "Forbidden",
        },
      ],
    },
  });
  new ApiObject(chart, "workspace-route-guard-binding", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicyBinding",
    metadata: metadata(GUARD, APPLICATION_SYNC_WAVES.admissionBinding),
    spec: { policyName: GUARD, validationActions: ["Deny"] },
  });
}
