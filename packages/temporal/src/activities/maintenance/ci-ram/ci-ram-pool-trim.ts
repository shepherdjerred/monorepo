import * as k8s from "@kubernetes/client-node";
import { Context } from "@temporalio/activity";
import { log } from "#observability/log.ts";
import {
  CI_RAM_POOL,
  CI_RAM_POOL_NODE,
  type RamPoolTrimObservation,
  type RamPoolTrimStatus,
  type RamTrimRecord,
  postTrimDrift,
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

type TrimSample = Required<
  Pick<RamTrimRecord, "finishedAt" | "residualDriftBytes">
>;

/**
 * Observe the first measurement *taken* after idle. The status writer and
 * publisher each run every 15s, so a new publishedAt alone can carry pre-trim
 * bytes. Keep this read separate from the write so losing it cannot retry trim.
 */
export async function sampleRamPoolTrim(
  dependencies: CiRamPoolTrimDependencies,
  poolGuid: string,
  wait: (ms: number) => Promise<void>,
): Promise<TrimSample | null> {
  const pod = await liskovCollector(dependencies);
  let idleAt: Date | undefined;
  for (let attempt = 0; attempt < 21; attempt++) {
    if (attempt > 0) await wait(2000);
    if (idleAt === undefined) {
      const status = await trimStatus(dependencies, pod);
      if (status === "suspended") return null;
      if (status === "running") continue;
      idleAt = dependencies.now();
    }
    const residualDriftBytes = postTrimDrift(
      await dependencies.readRoute(),
      poolGuid,
      idleAt,
      dependencies.now(),
    );
    if (residualDriftBytes === "waiting") continue;
    if (
      residualDriftBytes === null ||
      (await trimStatus(dependencies, pod)) !== "idle"
    )
      return null;
    return { finishedAt: idleAt.toISOString(), residualDriftBytes };
  }
  return null;
}

function clusterDependencies(): CiRamPoolTrimDependencies {
  const kc = new k8s.KubeConfig();
  kc.loadFromCluster();
  const core = kc.makeApiClient(k8s.CoreV1Api);
  return {
    async readRoute() {
      try {
        const map = await core.readNamespacedConfigMap({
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
  async sampleCiRamPoolTrim(poolGuid: string): Promise<TrimSample | null> {
    const context = Context.current();
    return sampleRamPoolTrim(clusterDependencies(), poolGuid, (ms) =>
      context.sleep(ms),
    );
  },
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
