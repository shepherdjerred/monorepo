import * as k8s from "@kubernetes/client-node";
import { log } from "#observability/log.ts";
import {
  CI_RAM_POOL,
  CI_RAM_POOL_NODE,
  type RamPoolTrimObservation,
  type RamPoolTrimStatus,
} from "#shared/ci-ram/ci-ram-pool-trim.ts";
import { CI_WORKSPACE_ROUTE_CONFIG_MAP } from "#shared/ci-ram/ci-workspace-route.ts";
import {
  execInZfsCollector,
  findZfsCollectorPods,
  selectZfsCollectorPods,
  type ZfsCollectorPod,
  type ZfsCollectorPodCandidate,
} from "#activities/homelab/zfs-maintenance.ts";
import { apiCode } from "#activities/maintenance/ci-workspace-golden.ts";
import { CI_NAMESPACE } from "#activities/maintenance/ci-workspace-reaper.ts";

/** Reads the trim state of every leaf vdev; never changes the pool. */
export const TRIM_STATUS_COMMAND = ["zpool", "status", "-t", CI_RAM_POOL];
const POOL_ABSENT = "ram-pool-absent";
// An absent pool is an expected boot/reclaim state. A failed inventory or a
// failed status command for a listed pool is still an observation failure.
const OBSERVE_TRIM_COMMAND = [
  "sh",
  "-c",
  String.raw`set -eu
pools="$(zpool list -H -o name)"
while IFS= read -r pool; do
  if [ "$pool" = "$1" ]; then
    exec zpool status -t "$1"
  fi
done <<EOF
$pools
EOF
printf '%s\n' "$2"`,
  "ci-ram-pool-observe-trim",
  CI_RAM_POOL,
  POOL_ABSENT,
] as const;
/** Checks the generation in the collector before starting a nonblocking trim. */
const TRIM_CURRENT_POOL = String.raw`
set -eu
actual_guid="$(zpool get -Hp -o value guid "$1")"
if [ "$actual_guid" != "$2" ]; then
  printf 'RAM pool GUID changed from %s to %s before trim\n' "$2" "$actual_guid" >&2
  exit 1
fi
exec zpool trim "$1"
`;

export type CiRamPoolTrimDependencies = {
  /** The route ConfigMap's data; an empty object when it does not exist. */
  readRoute: () => Promise<Record<string, string>>;
  listCollectorPods: () => Promise<readonly ZfsCollectorPodCandidate[]>;
  execInPod: (
    pod: ZfsCollectorPod,
    command: readonly string[],
  ) => Promise<string>;
  now: () => Date;
};

/**
 * `zpool status -t` prints each leaf vdev's manual trim state in parentheses
 * (OpenZFS `print_status_trim`): `N% trimmed, started at …` while one runs,
 * `N% trimmed, suspended, started at …` once suspended, `100% trimmed,
 * completed at …` when done, and `untrimmed` before the first or after a
 * cancel. Anything else, including `trim unsupported`, fails loudly rather
 * than reading as idle.
 */
export function parseTrimStatus(output: string): RamPoolTrimStatus {
  if (
    !new RegExp(String.raw`^\s*pool:\s+${CI_RAM_POOL}\s*$`, "mu").test(output)
  )
    throw new Error(`zpool status -t did not describe ${CI_RAM_POOL}`);
  if (output.includes("(trim unsupported)"))
    throw new Error(`${CI_RAM_POOL} reports a vdev that does not support trim`);
  if (/\(\d+% trimmed, started at /u.test(output)) return "running";
  if (/\(\d+% trimmed, suspended, started at /u.test(output))
    return "suspended";
  if (/\(\d+% trimmed, completed at |\(untrimmed\)/u.test(output))
    return "idle";
  throw new Error(
    `zpool status -t printed no trim state for ${CI_RAM_POOL}'s vdev`,
  );
}

/** The collector on liskov, the only node with the RAM pool; other nodes are never touched. */
async function liskovCollector(
  dependencies: CiRamPoolTrimDependencies,
): Promise<ZfsCollectorPod> {
  const pods = await dependencies.listCollectorPods();
  const candidates = pods.filter(
    (pod) => pod.spec?.nodeName === CI_RAM_POOL_NODE,
  );
  const [pod] = selectZfsCollectorPods(candidates, [CI_RAM_POOL_NODE]);
  if (pod === undefined)
    throw new Error(`No zfs-zpool-collector pod on ${CI_RAM_POOL_NODE}`);
  return pod;
}

async function trimStatus(
  dependencies: CiRamPoolTrimDependencies,
  pod: ZfsCollectorPod,
): Promise<RamPoolTrimStatus> {
  return parseTrimStatus(
    await dependencies.execInPod(pod, TRIM_STATUS_COMMAND),
  );
}

/**
 * Reads the route the pool's publisher wrote and whether a trim is running.
 * The status is read first and dated by this activity's clock, which the
 * coordinator compares with the route's `publishedAt`.
 */
export async function observeRamPoolTrim(
  dependencies: CiRamPoolTrimDependencies,
): Promise<RamPoolTrimObservation> {
  const pod = await liskovCollector(dependencies);
  const status = await dependencies.execInPod(pod, OBSERVE_TRIM_COMMAND);
  const observedAt = dependencies.now().toISOString();
  const data = await dependencies.readRoute();
  const absent = status.trim() === POOL_ABSENT;
  if (absent && data["state"] !== undefined && data["state"] !== "absent") {
    throw new Error(
      `${CI_RAM_POOL} was absent with route state ${data["state"]}`,
    );
  }
  return {
    observedAt,
    route: {
      state: data["state"],
      poolGuid: data["poolGuid"],
      residentBytes: data["residentBytes"],
      allocBytes: data["allocBytes"],
      publishedAt: data["publishedAt"],
    },
    trim: absent ? "idle" : parseTrimStatus(status),
  };
}

export type RamPoolTrimRequest = "started" | "running" | "suspended";

/**
 * Starts a trim on liskov's RAM pool unless one is already running or an
 * operator suspended one. Checking first makes a retry after a lost response
 * see its own trim running instead of failing on it.
 */
export async function requestRamPoolTrim(
  dependencies: CiRamPoolTrimDependencies,
  poolGuid: string,
): Promise<RamPoolTrimRequest> {
  const pod = await liskovCollector(dependencies);
  const status = await trimStatus(dependencies, pod);
  if (status !== "idle") return status;
  await dependencies.execInPod(pod, [
    "sh",
    "-c",
    TRIM_CURRENT_POOL,
    "ci-ram-pool-trim",
    CI_RAM_POOL,
    poolGuid,
  ]);
  return "started";
}

function clusterDependencies(): CiRamPoolTrimDependencies {
  return {
    async readRoute() {
      const kc = new k8s.KubeConfig();
      kc.loadFromCluster();
      try {
        const map = await kc
          .makeApiClient(k8s.CoreV1Api)
          .readNamespacedConfigMap({
            name: CI_WORKSPACE_ROUTE_CONFIG_MAP,
            namespace: CI_NAMESPACE,
          });
        return map.data ?? {};
      } catch (error: unknown) {
        if (apiCode(error) === 404) return {};
        throw error;
      }
    },
    listCollectorPods: findZfsCollectorPods,
    execInPod: execInZfsCollector,
    now: () => new Date(),
  };
}

export type CiRamPoolTrimActivities = typeof ciRamPoolTrimActivities;

export const ciRamPoolTrimActivities = {
  async observeCiRamPoolTrim(): Promise<RamPoolTrimObservation> {
    return await observeRamPoolTrim(clusterDependencies());
  },
  async requestCiRamPoolTrim(input: {
    poolGuid: string;
    driftBytes: number;
  }): Promise<RamPoolTrimRequest> {
    const outcome = await requestRamPoolTrim(
      clusterDependencies(),
      input.poolGuid,
    );
    log("info", "CI RAM pool trim requested", { ...input, outcome });
    return outcome;
  },
};
