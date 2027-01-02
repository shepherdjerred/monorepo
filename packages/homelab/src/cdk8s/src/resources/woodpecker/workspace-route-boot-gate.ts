import {
  CI_WORKSPACE_STORAGE_CLASS,
  CI_WORKSPACE_VOLUME_SIZE,
} from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import {
  type KubectlApiClientPaths,
  PRODUCTION_KUBECTL_API_CLIENT,
  kubectlApiClient,
} from "@shepherdjerred/homelab/cdk8s/src/misc/kubectl-script-container.ts";
import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import { CI_WORKSPACE_GOLDEN_CONFIG_MAP } from "./workspace-clone-policy.ts";
import {
  BOOT_ID_PATH,
  CI_RAM_WORKSPACE_STATE_LABEL,
  CI_WORKSPACE_ROUTE_CONFIG_MAP,
  DEGRADED_ROUTE,
  KUBECTL_REQUEST_TIMEOUT,
  nvmeGoldenTest,
} from "./workspace-route.ts";

type BootGatePaths = KubectlApiClientPaths & {
  readonly bootIdPath: string;
  readonly intervalSeconds: number;
};

const PRODUCTION_BOOT_GATE: BootGatePaths = {
  ...PRODUCTION_KUBECTL_API_CLIENT,
  bootIdPath: BOOT_ID_PATH,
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
    statusAt: "",
  };
  const fixed = Object.entries(degraded)
    .map(([key, value]) => `"${key}":"${value}"`)
    .join(",");
  return `
set -euo pipefail

NS="${WOODPECKER_CI_NAMESPACE}"
ROUTE="${CI_WORKSPACE_ROUTE_CONFIG_MAP}"

${kubectlApiClient(paths, KUBECTL_REQUEST_TIMEOUT)}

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
