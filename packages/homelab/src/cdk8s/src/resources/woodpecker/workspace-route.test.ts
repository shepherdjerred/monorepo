import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, test } from "vitest";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { renderAdmissionPolicies } from "./admission-policy-test-support.ts";
import {
  CI_RAM_ADMISSION_FREE_BYTES,
  CI_RAM_GOLDEN_CONFIG_MAP,
  CI_WORKSPACE_ROUTE_CONFIG_MAP,
  WORKSPACE_ROUTE_VARIABLES,
  createWorkspaceRoutePolicy,
  workspaceRoutePublisherScript,
} from "./workspace-route.ts";
import {
  BOOT_GATE_DEGRADED_REASON,
  workspaceRouteBootGateScript,
} from "./workspace-route-boot-gate.ts";
import { CI_WORKSPACE_VOLUME_SIZE } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import { CI_WORKSPACE_GOLDEN_CONFIG_MAP } from "./workspace-clone-policy.ts";

const GIB = 1024 ** 3;
/** The resident budget the publisher is given: the pool's 13Gi reservation. */
const BUDGET = 13 * GIB;
const GUID = "1234567890";
const NVME_GOLDEN = "ci-workspace-golden-5950762fef12-aaaaaaaa";
const RAM_GOLDEN = "ci-workspace-golden-ram-5950762fef12-bbbbbbbb";

/** A kubectl that serves golden ConfigMaps from files and records the applied route. */
const FAKE_KUBECTL = `#!/usr/bin/env bash
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
echo "$*" >> "$dir/kubectl.log"
if [[ " $* " == *" apply "* ]]; then cat > "$dir/applied.yaml"; exit 0; fi
name=""; prev=""
for arg in "$@"; do
  if [[ "$prev" == "configmap" ]]; then name="$arg"; fi
  prev="$arg"
done
if [[ -n "$name" ]]; then
  if [[ -f "$dir/fail-$name" ]]; then echo "error: configmaps is forbidden" >&2; exit 1; fi
  if [[ -f "$dir/cm-$name" ]]; then cat "$dir/cm-$name"; fi
  exit 0
fi
echo "unexpected kubectl $*" >&2
exit 2
`;

const RouteSchema = z.object({
  metadata: z.object({
    name: z.string(),
    namespace: z.string(),
    labels: z.record(z.string(), z.string()),
  }),
  data: z.object({
    state: z.string(),
    reason: z.string(),
    route: z.string(),
    storageClassName: z.string(),
    storage: z.string(),
    snapshot: z.string(),
    poolGuid: z.string(),
    freeBytes: z.string(),
    residentBytes: z.string(),
    allocBytes: z.string(),
    statusAt: z.string(),
    bootId: z.string(),
    publishedAt: z.string(),
  }),
});

type Fixture = {
  /**
   * `<health> <guid> <free> <age seconds> <resident> <alloc>`, or undefined
   * for no status file. `resident: null` writes a status line without either
   * reading, `alloc: null` one without the allocated bytes, as an older pool
   * container wrote.
   */
  readonly status?: {
    health: string;
    free: number;
    ageSeconds: number;
    resident?: number | null;
    alloc?: number | null;
  };
  readonly nvme?: string;
  readonly ram?: string;
  readonly failing?: string;
};

const directories: string[] = [];
afterEach(async () => {
  for (const directory of directories.splice(0))
    await rm(directory, { recursive: true, force: true });
});

/** A scratch directory holding the fake kubectl and a `boot-1` boot ID. */
async function fakeNode(kubectl: string) {
  const dir = await mkdtemp(path.join(tmpdir(), "workspace-route-"));
  directories.push(dir);
  await Bun.write(path.join(dir, "kubectl"), kubectl);
  await Bun.spawn(["chmod", "+x", path.join(dir, "kubectl")], {
    windowsHide: true,
  }).exited;
  await Bun.write(path.join(dir, "boot_id"), "boot-1\n");
  return dir;
}

/** The in-cluster API server address kubelet gives the test pods. */
const API_HOST = "10.96.0.1";

/** The script's own API client paths inside a scratch directory. */
const apiClientPaths = (dir: string) => ({
  cacheDir: path.join(dir, "cache"),
  kubeconfigPath: path.join(dir, "kubeconfig"),
  serviceAccountDir: path.join(dir, "serviceaccount"),
});

/**
 * Asserts each kubectl call used the in-cluster kubeconfig the script wrote,
 * bounded at 10 seconds: kubectl ignores its in-cluster configuration once
 * `--request-timeout` overrides the client, so the kubeconfig must name it.
 */
async function expectBoundedInClusterCalls(
  dir: string,
  calls: readonly string[],
) {
  const paths = apiClientPaths(dir);
  for (const call of calls) {
    expect(call).toContain(`--kubeconfig=${paths.kubeconfigPath}`);
    expect(call).toContain("--request-timeout=10s");
  }
  const KubeconfigSchema = z.object({
    clusters: z.array(
      z.object({
        cluster: z.object({
          server: z.string(),
          "certificate-authority": z.string(),
        }),
      }),
    ),
    users: z.array(z.object({ user: z.object({ tokenFile: z.string() }) })),
    "current-context": z.string(),
  });
  const kubeconfig = KubeconfigSchema.parse(
    parseYaml(await Bun.file(paths.kubeconfigPath).text()),
  );
  expect(kubeconfig.clusters[0]?.cluster).toEqual({
    server: `https://${API_HOST}:443`,
    "certificate-authority": `${paths.serviceAccountDir}/ca.crt`,
  });
  expect(kubeconfig.users[0]?.user.tokenFile).toBe(
    `${paths.serviceAccountDir}/token`,
  );
  expect(kubeconfig["current-context"]).toBe("in-cluster");
}

/** The node's fake kubectl first on PATH, and kubelet's API server address. */
const nodeEnv = (dir: string) => ({
  ...Bun.env,
  PATH: `${dir}:${Bun.env["PATH"] ?? ""}`,
  KUBERNETES_SERVICE_HOST: API_HOST,
  KUBERNETES_SERVICE_PORT: "443",
});

/** Runs a script on the fake node. */
async function runOn(dir: string, script: string) {
  const child = Bun.spawn(["bash", "-c", script], {
    env: nodeEnv(dir),
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const stdout = new Response(child.stdout).text();
  const stderr = new Response(child.stderr).text();
  return {
    exitCode: await child.exited,
    stdout: await stdout,
    stderr: await stderr,
  };
}

async function publish(fixture: Fixture) {
  const dir = await fakeNode(FAKE_KUBECTL);
  if (fixture.status !== undefined) {
    const stamp = Math.floor(Date.now() / 1000) - fixture.status.ageSeconds;
    const fields = [
      fixture.status.health,
      GUID,
      String(fixture.status.free),
      String(stamp),
    ];
    if (fixture.status.resident !== null) {
      fields.push(String(fixture.status.resident ?? 4 * GIB));
      if (fixture.status.alloc !== null)
        fields.push(String(fixture.status.alloc ?? 3 * GIB));
    }
    await Bun.write(path.join(dir, "status"), `${fields.join(" ")}\n`);
  }
  if (fixture.nvme !== undefined)
    await Bun.write(
      path.join(dir, `cm-${CI_WORKSPACE_GOLDEN_CONFIG_MAP}`),
      fixture.nvme,
    );
  if (fixture.ram !== undefined)
    await Bun.write(
      path.join(dir, `cm-${CI_RAM_GOLDEN_CONFIG_MAP}`),
      fixture.ram,
    );
  if (fixture.failing !== undefined)
    await Bun.write(path.join(dir, `fail-${fixture.failing}`), "");
  const script = workspaceRoutePublisherScript(BUDGET, {
    statusPath: path.join(dir, "status"),
    ...apiClientPaths(dir),
    bootIdPath: path.join(dir, "boot_id"),
    heartbeatPath: path.join(dir, "heartbeat"),
    once: true,
  });
  const result = await runOn(dir, script);
  const applied = Bun.file(path.join(dir, "applied.yaml"));
  const heartbeat = Bun.file(path.join(dir, "heartbeat"));
  const kubectlLog = Bun.file(path.join(dir, "kubectl.log"));
  return {
    ...result,
    dir,
    heartbeat: (await heartbeat.exists()) ? await heartbeat.text() : undefined,
    kubectlCalls: (await kubectlLog.exists())
      ? kubectlLines(await kubectlLog.text())
      : [],
    route: (await applied.exists())
      ? RouteSchema.parse(parseYaml(await applied.text()))
      : undefined,
  };
}

function kubectlLines(log: string): string[] {
  return log.split("\n").filter(Boolean);
}

const NVME = `${NVME_GOLDEN} ${CI_WORKSPACE_VOLUME_SIZE}`;
const RAM = `${RAM_GOLDEN} 12Gi ${GUID}`;
const ONLINE_ROOMY = { health: "ONLINE", free: 20 * GIB, ageSeconds: 1 };

describe("workspace route publisher", () => {
  test("ready: a healthy pool with room and a golden for this pool generation clones the RAM golden", async () => {
    const { exitCode, route, stderr } = await publish({
      status: ONLINE_ROOMY,
      nvme: NVME,
      ram: RAM,
    });
    expect(exitCode, stderr).toBe(0);
    expect(route?.metadata).toEqual({
      name: CI_WORKSPACE_ROUTE_CONFIG_MAP,
      namespace: "woodpecker-ci",
      labels: { "ci.sjer.red/ram-workspace-state": "ready" },
    });
    expect(route?.data).toMatchObject({
      state: "ready",
      route: "ram",
      storageClassName: "ci-workspace-ram",
      storage: "12Gi",
      snapshot: RAM_GOLDEN,
      poolGuid: GUID,
      residentBytes: String(4 * GIB),
      allocBytes: String(3 * GIB),
      bootId: "boot-1",
    });
  });

  test("full: under the quota plus margin, the next claim goes to NVMe even though the pool is healthy", async () => {
    expect(CI_RAM_ADMISSION_FREE_BYTES).toBe(14 * GIB);
    // A first large verify has grown and left one byte less than a second
    // workspace's 12Gi quota plus 2 GiB margin.
    const full = await publish({
      status: { ...ONLINE_ROOMY, free: CI_RAM_ADMISSION_FREE_BYTES - 1 },
      nvme: NVME,
      ram: RAM,
    });
    expect(full.route?.data).toMatchObject({
      state: "full",
      route: "nvme-degraded",
      storageClassName: "ci-workspace",
      storage: CI_WORKSPACE_VOLUME_SIZE,
      snapshot: NVME_GOLDEN,
    });
    expect(full.route?.data.reason).toContain("under the 15032385536");
    // Exactly the threshold still admits.
    const edge = await publish({
      status: { ...ONLINE_ROOMY, free: CI_RAM_ADMISSION_FREE_BYTES },
      nvme: NVME,
      ram: RAM,
    });
    expect(edge.route?.data.state).toBe("ready");
  });

  test("full: a pool whose tmpfs holds its whole reservation sends the next claim to NVMe, whatever ZFS reports free", async () => {
    // ZFS reports room, but freed blocks autotrim has not returned still hold
    // memory: the tmpfs is at the reservation.
    const full = await publish({
      status: { ...ONLINE_ROOMY, resident: BUDGET },
      nvme: NVME,
      ram: RAM,
    });
    expect(full.route?.data).toMatchObject({
      state: "full",
      route: "nvme-degraded",
      storageClassName: "ci-workspace",
      snapshot: NVME_GOLDEN,
      residentBytes: String(BUDGET),
    });
    expect(full.route?.data.reason).toBe(
      `the RAM pool's tmpfs holds ${String(BUDGET)} bytes, at or above its ${String(BUDGET)}-byte memory reservation`,
    );
    const under = await publish({
      status: { ...ONLINE_ROOMY, resident: BUDGET - 1 },
      nvme: NVME,
      ram: RAM,
    });
    expect(under.route?.data.state).toBe("ready");
  });

  test("a status line without a resident memory reading is not trusted", async () => {
    const { route } = await publish({
      status: { ...ONLINE_ROOMY, resident: null },
      nvme: NVME,
      ram: RAM,
    });
    expect(route?.data).toMatchObject({
      state: "absent",
      route: "nvme-degraded",
      reason: "the RAM pool status has no resident memory reading",
    });
  });

  test("a status line without an allocated bytes reading is not trusted", async () => {
    const { route } = await publish({
      status: { ...ONLINE_ROOMY, alloc: null },
      nvme: NVME,
      ram: RAM,
    });
    expect(route?.data).toMatchObject({
      state: "absent",
      route: "nvme-degraded",
      reason: "the RAM pool status has no allocated bytes reading",
      allocBytes: "",
    });
  });

  test("the resident budget must be a positive whole number of bytes", () => {
    expect(() => workspaceRoutePublisherScript(0)).toThrow(
      "positive whole number of bytes",
    );
    expect(() => workspaceRoutePublisherScript(1.5)).toThrow(
      "positive whole number of bytes",
    );
  });

  test("seeding: after a reboot the old golden belongs to another pool generation", async () => {
    const { route } = await publish({
      status: ONLINE_ROOMY,
      nvme: NVME,
      ram: `${RAM_GOLDEN} 12Gi 999`,
    });
    expect(route?.data).toMatchObject({
      state: "seeding",
      route: "nvme-degraded",
      storageClassName: "ci-workspace",
      snapshot: NVME_GOLDEN,
    });
    const none = await publish({ status: ONLINE_ROOMY, nvme: NVME });
    expect(none.route?.data.state).toBe("seeding");
  });

  test("absent: a missing, stale or unhealthy pool degrades with its reason", async () => {
    for (const [status, reason] of [
      [undefined, "missing or older than 60s"],
      [{ ...ONLINE_ROOMY, ageSeconds: 61 }, "missing or older than 60s"],
      [
        { health: "MISSING", free: 0, ageSeconds: 1 },
        "the RAM pool is MISSING",
      ],
      [
        { health: "SUSPENDED", free: 0, ageSeconds: 1 },
        "the RAM pool is SUSPENDED",
      ],
    ] as const) {
      const { route } = await publish({ status, nvme: NVME, ram: RAM });
      expect(route?.data).toMatchObject({
        state: "absent",
        route: "nvme-degraded",
        storageClassName: "ci-workspace",
        snapshot: NVME_GOLDEN,
      });
      expect(route?.data.reason).toContain(reason);
      expect(route?.metadata.labels).toEqual({
        "ci.sjer.red/ram-workspace-state": "absent",
      });
    }
  });

  test("a degraded claim starts empty, as ordinary workspaces do, when no NVMe golden is selected", async () => {
    const { route } = await publish({ status: undefined, ram: RAM });
    expect(route?.data).toMatchObject({
      state: "absent",
      snapshot: "",
      statusAt: "",
    });
    // A RAM golden is never offered to an NVMe claim.
    const crossed = await publish({
      status: undefined,
      nvme: `${RAM_GOLDEN} ${CI_WORKSPACE_VOLUME_SIZE}`,
    });
    expect(crossed.route?.data.snapshot).toBe("");
  });

  test("an API error stops the publisher instead of publishing a guess", async () => {
    const { exitCode, route, stderr, heartbeat } = await publish({
      status: ONLINE_ROOMY,
      nvme: NVME,
      ram: RAM,
      failing: CI_RAM_GOLDEN_CONFIG_MAP,
    });
    expect(exitCode).not.toBe(0);
    expect(stderr).toContain("forbidden");
    expect(route).toBeUndefined();
    // No heartbeat either, so the liveness probe restarts a publisher that
    // keeps failing.
    expect(heartbeat).toBeUndefined();
  });

  test("every publish stamps publishedAt and the heartbeat, with each API call bounded at 10 seconds", async () => {
    const before = Math.floor(Date.now() / 1000);
    const { exitCode, stderr, route, heartbeat, kubectlCalls, dir } =
      await publish({
        status: ONLINE_ROOMY,
        nvme: NVME,
        ram: RAM,
      });
    const after = Math.floor(Date.now() / 1000);
    expect(exitCode, stderr).toBe(0);
    // A new value every publish, so the ConfigMap's resourceVersion moves
    // even on an idle pool and CIRamRouteStale can see a stopped publisher.
    const publishedAt = Number(route?.data.publishedAt);
    expect(publishedAt).toBeGreaterThanOrEqual(before);
    expect(publishedAt).toBeLessThanOrEqual(after);
    const statusAt = Number(route?.data.statusAt);
    expect(statusAt).toBeGreaterThanOrEqual(before - ONLINE_ROOMY.ageSeconds);
    expect(statusAt).toBeLessThanOrEqual(publishedAt - ONLINE_ROOMY.ageSeconds);
    expect(heartbeat).toBe(`${String(publishedAt)}\n`);
    // Two golden reads and the apply.
    expect(kubectlCalls).toHaveLength(3);
    await expectBoundedInClusterCalls(dir, kubectlCalls);
  });
});

/**
 * A kubectl for the boot gate. Successive reads of the route answer from
 * `published`, one `<resourceVersion> <bootId>` line per read (`-` for no
 * ConfigMap), holding the last. Patches are recorded and answered from
 * `patch-results` (`ok`, `conflict` or `forbidden`), one line per patch.
 */
const FAKE_GATE_KUBECTL = `#!/usr/bin/env bash
set -euo pipefail
dir="$(cd "$(dirname "$0")" && pwd)"
echo "$*" >> "$dir/kubectl.log"
if [[ -f "$dir/fail" ]]; then echo "error: configmaps \\"${CI_WORKSPACE_ROUTE_CONFIG_MAP}\\" is forbidden" >&2; exit 1; fi
if [[ " $* " == *" patch configmap ${CI_WORKSPACE_ROUTE_CONFIG_MAP} "* ]]; then
  n=$(( $(cat "$dir/patches") + 1 ))
  echo "$n" > "$dir/patches"
  for arg; do last="$arg"; done
  printf '%s\\n' "$last" >> "$dir/patched.jsonl"
  case "$(sed -n "\${n}p" "$dir/patch-results")" in
    conflict) echo 'Error from server (Conflict): Operation cannot be fulfilled on configmaps "${CI_WORKSPACE_ROUTE_CONFIG_MAP}": the object has been modified; please apply your changes to the latest version and try again' >&2; exit 1 ;;
    forbidden) echo 'Error from server (Forbidden): configmaps "${CI_WORKSPACE_ROUTE_CONFIG_MAP}" is forbidden: cannot patch resource' >&2; exit 1 ;;
    *) echo "configmap/${CI_WORKSPACE_ROUTE_CONFIG_MAP} patched"; exit 0 ;;
  esac
fi
if [[ " $* " == *" get configmap ${CI_WORKSPACE_GOLDEN_CONFIG_MAP} "* ]]; then
  if [[ -f "$dir/nvme" ]]; then cat "$dir/nvme"; fi
  exit 0
fi
if [[ " $* " == *" get configmap ${CI_WORKSPACE_ROUTE_CONFIG_MAP} "* ]]; then
  calls=$(( $(cat "$dir/calls") + 1 ))
  echo "$calls" > "$dir/calls"
  if (( calls > 20 )); then echo "the gate never stopped asking" >&2; exit 3; fi
  line="$(sed -n "\${calls}p" "$dir/published")"
  if [[ -z "$line" ]]; then line="$(tail -n 1 "$dir/published")"; fi
  if [[ "$line" != "-" ]]; then printf '%s' "$line"; fi
  exit 0
fi
echo "unexpected kubectl $*" >&2
exit 2
`;

const RoutePatchSchema = z.object({
  metadata: z.object({
    resourceVersion: z.string(),
    labels: z.record(z.string(), z.string()),
  }),
  data: z.record(z.string(), z.string()),
});

async function gate(
  published: readonly string[],
  options: {
    nvme?: string;
    patchResults?: readonly string[];
    failing?: boolean;
  } = {},
) {
  const dir = await fakeNode(FAKE_GATE_KUBECTL);
  await Bun.write(path.join(dir, "published"), `${published.join("\n")}\n`);
  await Bun.write(path.join(dir, "calls"), "0\n");
  await Bun.write(path.join(dir, "patches"), "0\n");
  await Bun.write(
    path.join(dir, "patch-results"),
    `${(options.patchResults ?? ["ok"]).join("\n")}\n`,
  );
  if (options.nvme !== undefined)
    await Bun.write(path.join(dir, "nvme"), options.nvme);
  if (options.failing === true) await Bun.write(path.join(dir, "fail"), "");
  const script = workspaceRouteBootGateScript({
    ...apiClientPaths(dir),
    bootIdPath: path.join(dir, "boot_id"),
    intervalSeconds: 0,
  });
  const result = await runOn(dir, script);
  const calls = await Bun.file(path.join(dir, "calls")).text();
  const patchLog = Bun.file(path.join(dir, "patched.jsonl"));
  const kubectlLog = Bun.file(path.join(dir, "kubectl.log"));
  return {
    ...result,
    dir,
    calls: Number(calls.trim()),
    patches: (await patchLog.exists())
      ? kubectlLines(await patchLog.text()).map((line) =>
          RoutePatchSchema.parse(JSON.parse(line)),
        )
      : [],
    kubectlCalls: (await kubectlLog.exists())
      ? kubectlLines(await kubectlLog.text())
      : [],
  };
}

describe("workspace route boot gate", () => {
  test("starts the agent at once when the route was published for this boot", async () => {
    const { exitCode, stdout, stderr, calls, patches } = await gate([
      "41 boot-1",
    ]);
    expect(exitCode, stderr).toBe(0);
    expect(calls).toBe(1);
    expect(patches).toEqual([]);
    expect(stdout).toContain(
      "the workspace route is published for this boot (boot-1)",
    );
  });

  test("starts the agent at once when no route exists, which the routing policy already degrades", async () => {
    const { exitCode, stdout, stderr, patches } = await gate(["-"]);
    expect(exitCode, stderr).toBe(0);
    expect(patches).toEqual([]);
    expect(stdout).toContain(
      `${CI_WORKSPACE_ROUTE_CONFIG_MAP} does not exist yet, so the routing policy sends every claim to NVMe; starting the agent`,
    );
  });

  test("a pool pod that cannot start never holds the agent: a route from an earlier boot is degraded to NVMe for this boot", async () => {
    const before = Math.floor(Date.now() / 1000);
    const { exitCode, stdout, stderr, calls, patches } = await gate(
      ["41 boot-0"],
      { nvme: NVME },
    );
    expect(exitCode, stderr).toBe(0);
    expect(calls).toBe(1);
    expect(stdout).toContain(
      "degraded the workspace route to NVMe for this boot (boot-1); starting the agent",
    );
    const [patch] = patches;
    // Only over the route it read: a newer publish would conflict.
    expect(patch?.metadata).toEqual({
      resourceVersion: "41",
      labels: { "ci.sjer.red/ram-workspace-state": "absent" },
    });
    expect(patch?.data).toEqual({
      state: "absent",
      reason: BOOT_GATE_DEGRADED_REASON,
      route: "nvme-degraded",
      storageClassName: "ci-workspace",
      storage: CI_WORKSPACE_VOLUME_SIZE,
      snapshot: NVME_GOLDEN,
      poolGuid: "",
      freeBytes: "",
      residentBytes: "",
      allocBytes: "",
      statusAt: "",
      bootId: "boot-1",
      publishedAt: expect.any(String),
    });
    expect(Number(patch?.data["publishedAt"])).toBeGreaterThanOrEqual(before);
    // The same keys the publisher owns, so its next apply takes them all back.
    expect(Object.keys(patch?.data ?? {}).toSorted()).toEqual(
      Object.keys(RouteSchema.shape.data.shape).toSorted(),
    );
    // A complete route for the policy, which routes it to NVMe.
    const valid = WORKSPACE_ROUTE_VARIABLES.find(
      (variable) => variable.name === "valid",
    )?.expression;
    for (const key of [
      "state",
      "reason",
      "route",
      "storageClassName",
      "storage",
      "snapshot",
    ]) {
      expect(valid).toContain(`'${key}'`);
      expect(patch?.data).toHaveProperty(key);
    }
  });

  test("a degraded route names no snapshot without a selected NVMe golden, and never a RAM one", async () => {
    for (const nvme of [
      undefined,
      `${RAM_GOLDEN} ${CI_WORKSPACE_VOLUME_SIZE}`,
    ]) {
      const { exitCode, stderr, patches } = await gate(
        ["41 boot-0"],
        nvme === undefined ? {} : { nvme },
      );
      expect(exitCode, stderr).toBe(0);
      expect(patches[0]?.data["snapshot"]).toBe("");
    }
  });

  test("a publish that lands first wins: on a conflict the gate reads again and starts on the publisher's route", async () => {
    const { exitCode, stdout, stderr, calls, patches } = await gate(
      ["41 boot-0", "42 boot-1"],
      { nvme: NVME, patchResults: ["conflict"] },
    );
    expect(exitCode, stderr).toBe(0);
    expect(calls).toBe(2);
    expect(patches).toHaveLength(1);
    expect(stdout).toContain(
      `${CI_WORKSPACE_ROUTE_CONFIG_MAP} changed while it was being degraded; reading it again`,
    );
    expect(stdout).toContain(
      "the workspace route is published for this boot (boot-1)",
    );
  });

  test("fails loudly on an API error instead of waiting silently", async () => {
    const read = await gate(["41 boot-1"], { failing: true });
    expect(read.exitCode).not.toBe(0);
    expect(read.calls).toBe(0);
    expect(read.stderr).toContain("forbidden");
    const patch = await gate(["41 boot-0"], {
      nvme: NVME,
      patchResults: ["forbidden"],
    });
    expect(patch.exitCode).not.toBe(0);
    expect(patch.stderr).toContain("Forbidden");
  });

  test("bounds every API call at 10 seconds", async () => {
    const { dir, kubectlCalls } = await gate(["41 boot-0"], { nvme: NVME });
    // The route read, the NVMe golden read and the patch.
    expect(kubectlCalls).toHaveLength(3);
    await expectBoundedInClusterCalls(dir, kubectlCalls);
  });
});

describe("workspace route policy", () => {
  const manifests = renderAdmissionPolicies(createWorkspaceRoutePolicy);
  const kind = (name: string) => {
    const manifest = manifests.find((candidate) => candidate.kind === name);
    if (manifest === undefined) throw new Error(`Missing ${name}`);
    return manifest;
  };

  test("one mutation decides RAM against NVMe for unsourced RAM claims, fed by the route ConfigMap", () => {
    expect(manifests.map((manifest) => manifest.kind)).toEqual([
      "MutatingAdmissionPolicy",
      "MutatingAdmissionPolicyBinding",
      "ValidatingAdmissionPolicy",
      "ValidatingAdmissionPolicyBinding",
    ]);
    const mutation = kind("MutatingAdmissionPolicy");
    expect(mutation.spec).toMatchObject({
      failurePolicy: "Fail",
      reinvocationPolicy: "Never",
      paramKind: { apiVersion: "v1", kind: "ConfigMap" },
    });
    // Only unsourced RAM-class claims reach the new CEL: no claim any agent
    // creates today (all `ci-workspace` or gate claims) is evaluated by it.
    expect(mutation.spec["matchConditions"]).toEqual([
      {
        name: "ram-workspace-claim",
        expression:
          "has(object.spec.storageClassName) && object.spec.storageClassName == 'ci-workspace-ram'",
      },
      {
        name: "no-source",
        expression:
          "!(has(object.spec.dataSource) || has(object.spec.dataSourceRef))",
      },
    ]);
    expect(kind("ValidatingAdmissionPolicy").spec["matchConditions"]).toEqual([
      {
        name: "ram-workspace-claim",
        expression:
          "has(object.spec.storageClassName) && object.spec.storageClassName == 'ci-workspace-ram'",
      },
    ]);
    expect(kind("MutatingAdmissionPolicyBinding").spec).toMatchObject({
      paramRef: {
        name: CI_WORKSPACE_ROUTE_CONFIG_MAP,
        namespace: "woodpecker-ci",
        parameterNotFoundAction: "Allow",
      },
      // The operator's canary claim is routed by its own binding instead.
      matchResources: {
        objectSelector: {
          matchExpressions: [
            {
              key: "ci.sjer.red/workspace-route-canary",
              operator: "DoesNotExist",
            },
          ],
        },
      },
    });
    const cel = JSON.stringify(mutation.spec);
    // RAM only for a complete, ready route naming a RAM golden of the RAM size.
    expect(cel).toContain("params.data['state'] == 'ready'");
    expect(cel).toContain(
      "params.data['snapshot'].startsWith('ci-workspace-golden-ram-')",
    );
    // Everything else becomes an NVMe workspace claim, labelled with its reason.
    expect(cel).toContain(
      "JSONPatch{op: 'replace', path: '/spec/storageClassName', value: 'ci-workspace'}",
    );
    expect(cel).toContain(
      `JSONPatch{op: 'replace', path: '/spec/resources/requests/storage', value: '${CI_WORKSPACE_VOLUME_SIZE}'}`,
    );
    expect(cel).toContain("/metadata/labels/ci.sjer.red~1workspace-route");
    // Every routed claim also carries the state it was decided in, which the
    // route share and the unavailable alert count.
    expect(cel).toContain(
      "/metadata/labels/ci.sjer.red~1workspace-route-state",
    );
    expect(cel).toContain(
      "variables.valid ? string(params.data['state']) : 'unpublished'",
    );
    // A claim without labels gets both in one map, not two competing adds.
    // Both values are strings: a dyn ConfigMap value beside a string literal
    // fails to compile on the API server.
    expect(cel).toContain(
      "value: {'ci.sjer.red/workspace-route': variables.ram ? 'ram' : 'nvme-degraded', 'ci.sjer.red/workspace-route-state': variables.routeState}",
    );
    expect(cel).toContain("'nvme-degraded'");
    expect(cel).toContain(
      "/metadata/annotations/ci.sjer.red~1workspace-route-reason",
    );
    expect(cel).toContain(
      "the workspace route ConfigMap is missing or incomplete",
    );
  });

  test("a route is complete with its six routing keys; publishedAt, bootId and the rest are tolerated, not required", () => {
    const valid = WORKSPACE_ROUTE_VARIABLES.find(
      (variable) => variable.name === "valid",
    );
    expect(valid?.expression).toBe(
      "params != null && has(params.data) && ['state', 'reason', 'route', 'storageClassName', 'storage', 'snapshot'].all(k, k in params.data)",
    );
    const cel = JSON.stringify(kind("MutatingAdmissionPolicy").spec);
    for (const informational of [
      "publishedAt",
      "statusAt",
      "bootId",
      "poolGuid",
      "freeBytes",
      "residentBytes",
      "allocBytes",
    ]) {
      expect(cel).not.toContain(informational);
    }
  });

  test("the guard admits a RAM claim only as a labelled 12Gi clone of a RAM golden", () => {
    const guard = JSON.stringify(kind("ValidatingAdmissionPolicy").spec);
    expect(guard).toContain(
      "object.spec.storageClassName == 'ci-workspace-ram'",
    );
    expect(guard).toContain(
      "object.spec.dataSource.name.startsWith('ci-workspace-golden-ram-')",
    );
    expect(guard).toContain(
      "object.spec.dataSourceRef.name.startsWith('ci-workspace-golden-ram-')",
    );
    expect(guard).toContain("compareTo(quantity('12Gi')) == 0");
    expect(guard).toContain("== 'ram'");
    expect(kind("ValidatingAdmissionPolicyBinding").spec).toMatchObject({
      validationActions: ["Deny"],
    });
  });
});
