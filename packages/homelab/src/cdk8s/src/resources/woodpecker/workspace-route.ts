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
import {
  type KubectlApiClientPaths,
  PRODUCTION_KUBECTL_API_CLIENT,
  kubectlApiClient,
} from "@shepherdjerred/homelab/cdk8s/src/misc/kubectl-script-container.ts";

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
/** Bounds every API call, so a hung connection cannot stall a route script. */
export const KUBECTL_REQUEST_TIMEOUT = "10s";
/** The node's boot ID, which every route decision records. */
export const BOOT_ID_PATH = "/proc/sys/kernel/random/boot_id";

type PublisherPaths = KubectlApiClientPaths & {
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
export const nvmeGoldenTest = (snapshot: string, size: string) =>
  `[[ "$${snapshot}" == ${CI_WORKSPACE_GOLDEN_SNAPSHOT_PREFIX}* && "$${snapshot}" != ${CI_RAM_GOLDEN_SNAPSHOT_PREFIX}* && "$${size}" == "${CI_WORKSPACE_VOLUME_SIZE}" ]]`;

const PRODUCTION_PATHS: PublisherPaths = {
  ...PRODUCTION_KUBECTL_API_CLIENT,
  statusPath: CI_RAM_POOL_STATUS_PATH,
  bootIdPath: BOOT_ID_PATH,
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
 * container's liveness probe. `statusAt` dates the pool's own reading of
 * `residentBytes` and `allocBytes` so Temporal can distinguish a post-trim
 * reading from a republication of the same bytes.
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

${kubectlApiClient(paths, KUBECTL_REQUEST_TIMEOUT)}

configmap() {
  api -n "$NS" get configmap "$1" --ignore-not-found -o "jsonpath=$2"
}

publish() {
  local now boot health="" guid="" free="" stamp="" resident="" alloc="" state reason class size snapshot route
  local nvme nvme_snapshot="" nvme_size="" ram ram_snapshot="" ram_size="" ram_guid=""
  boot="$(cat "${paths.bootIdPath}")"
  if [[ -r "${paths.statusPath}" ]]; then
    read -r health guid free stamp resident alloc < "${paths.statusPath}"
  fi
  # Read the publisher's clock after opening the atomic status file. A new
  # sample can land across a second boundary between those two operations.
  now="$(date +%s)"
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
  statusAt: "$stamp"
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
