import { expect, test, vi } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import {
  initialMaintenanceState,
  type GoldenRamSeedPreflight,
  type MaintenanceCandidate,
  type MaintenanceObservation,
  type MaintenanceRequest,
} from "#shared/ci-maintenance.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  AUTO_UNBLOCK_ON_NEW_FINGERPRINT_PATCH,
  GOLDEN_RAM_PATCH,
  GOLDEN_RAM_PREFLIGHT_PATCH,
  GOLDEN_RAM_RENEWAL_PATCH,
} from "./maintenance.ts";
import {
  RAM_TRIM_ON_FULL_PATCH,
  RAM_TRIM_PATCH,
} from "./maintenance-ram-trim.ts";
import {
  idleRamPoolTrim,
  patchIds,
  withMaintenanceWorkers as withWorkers,
} from "./maintenance-test-support.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const WORKFLOWS = new URL("../index.ts", import.meta.url).pathname;
const BEFORE_GOLDEN_RAM = new URL(
  "fixtures/maintenance-before-golden-ram.ts",
  import.meta.url,
).pathname;
const SOURCE = "c".repeat(40);
const NVME_SNAPSHOT = "ci-workspace-golden-cccccccccccc-11111111";
const RAM_SNAPSHOT = "ci-workspace-golden-ram-cccccccccccc-22222222";
const POOL_A = "1234567890123456789";
const POOL_B = "9876543210987654321";
// The coordinator's earlier patches, which the frozen fixture records too:
// inspection tracking first, ahead of the inspection, then bounded stalls.
const INSPECTION_TRACKING_PATCH = "ci-maintenance-inspection-tracking-v1";
const BOUNDED_STALLS_PATCH = "ci-maintenance-bounded-stalls-v1";
const nvmeCandidate: MaintenanceCandidate = {
  kind: "workspace-golden",
  source: SOURCE,
  fingerprint: "golden-v1",
  frozen: false,
};
const ramCandidate = (poolGuid: string): MaintenanceCandidate => ({
  kind: "workspace-golden-ram",
  source: SOURCE,
  fingerprint: `${NVME_SNAPSHOT}@${poolGuid}`,
  frozen: false,
});
test("an execution recorded before the RAM kind replays, then seeds the RAM golden on its next tick", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const workflowId = `maintenance-golden-ram-${crypto.randomUUID()}`;
  const submitted: MaintenanceRequest[] = [];
  const calls: string[] = [];
  let ram = ramCandidate(POOL_A);
  const observation: MaintenanceObservation = {
    enabled: true,
    busy: false,
    pending: null,
    candidates: [nvmeCandidate],
  };
  const repo = {
    inspectCiMaintenance: () => structuredClone(observation),
    submitCiMaintenance: (request: MaintenanceRequest) => {
      submitted.push(request);
      return 50 + submitted.length;
    },
  };
  const infra = {
    ...idleRamPoolTrim,
    publishCiWorkspaceGoldenSnapshot: () => {
      calls.push("publish nvme");
      return { snapshot: NVME_SNAPSHOT, deleted: [] };
    },
    inspectCiWorkspaceGoldenRam: (source: string) => {
      calls.push(`inspect ram ${source}`);
      return ram;
    },
    ensureCiWorkspaceGoldenRamClaim: () => {
      calls.push("ensure ram claim");
      return { poolGuid: POOL_A, action: "created" };
    },
    prepareCiWorkspaceGoldenRamSeed: () => {
      calls.push("prepare ram seed");
      return { status: "ready", deleted: [] };
    },
    publishCiWorkspaceGoldenRamSnapshot: (request: MaintenanceRequest) => {
      calls.push(`publish ram ${request.fingerprint}`);
      return { snapshot: RAM_SNAPSHOT, deleted: [], poolGuid: POOL_A };
    },
  };
  const handle = environment.client.workflow.getHandle(workflowId);
  const memo = async () => {
    const description = await handle.describe();
    return description.memo?.["ciMaintenance"];
  };
  try {
    // Before: the coordinator as deployed refreshes and selects the NVMe golden.
    await withWorkers(
      environment,
      { workflowsPath: BEFORE_GOLDEN_RAM, repo, infra },
      async () => {
        await environment.client.workflow.start("runCiMaintenanceCoordinator", {
          workflowId,
          taskQueue: TASK_QUEUES.WORKFLOWS,
        });
        await vi.waitFor(() => expect(submitted).toHaveLength(1), {
          timeout: 20_000,
        });
        observation.pending = {
          number: 51,
          source: SOURCE,
          status: "success",
          deferred: false,
        };
        await handle.signal("maintenanceTick");
        await vi.waitFor(
          async () =>
            expect(await memo()).toMatchObject({
              completed: { "workspace-golden": "golden-v1" },
            }),
          { timeout: 20_000 },
        );
      },
    );
    expect(calls).toEqual(["publish nvme"]);
    const recorded = await handle.fetchHistory();
    expect(patchIds(recorded)).toEqual([
      INSPECTION_TRACKING_PATCH,
      BOUNDED_STALLS_PATCH,
    ]);
    // Every recorded tick reached candidate selection with the NVMe candidate
    // present, where the new code would read the RAM candidate unpatched.
    await Worker.runReplayHistory(
      { workflowBundle: await workflowBundleFor(WORKFLOWS) },
      recorded,
    );

    // After: the new code takes over the same execution.
    observation.pending = null;
    await withWorkers(
      environment,
      { workflowsPath: WORKFLOWS, repo, infra },
      async () => {
        await handle.signal("maintenanceTick");
        await vi.waitFor(() => expect(submitted).toHaveLength(2), {
          timeout: 20_000,
        });
        expect(submitted[1]).toMatchObject({
          kind: "workspace-golden-ram",
          source: SOURCE,
          fingerprint: `${NVME_SNAPSHOT}@${POOL_A}`,
        });
        expect(calls).toEqual([
          "publish nvme",
          `inspect ram ${SOURCE}`,
          "ensure ram claim",
          "prepare ram seed",
        ]);

        // The seed succeeds: its claim is snapshotted and selected.
        observation.pending = {
          number: 52,
          source: SOURCE,
          status: "success",
          deferred: false,
        };
        await handle.signal("maintenanceTick");
        await vi.waitFor(
          async () =>
            expect(await memo()).toMatchObject({
              completed: {
                "workspace-golden": "golden-v1",
                "workspace-golden-ram": `${NVME_SNAPSHOT}@${POOL_A}`,
              },
              goldenRamSnapshot: null,
              pending: null,
            }),
          // Each tick also runs the RAM pool trim check on the infra queue.
          { timeout: 20_000 },
        );
        expect(calls).toContain(`publish ram ${NVME_SNAPSHOT}@${POOL_A}`);
        // The same fingerprint again is not seeded twice.
        expect(submitted).toHaveLength(2);

        // A reboot recreates the pool with a new GUID: seed it again.
        observation.pending = null;
        ram = ramCandidate(POOL_B);
        await handle.signal("maintenanceTick");
        await vi.waitFor(() => expect(submitted).toHaveLength(3), {
          timeout: 20_000,
        });
        expect(submitted[2]?.fingerprint).toBe(`${NVME_SNAPSHOT}@${POOL_B}`);

        const history = await handle.fetchHistory();
        // The RAM kind's marker follows #5489's, which the takeover replays,
        // and the RAM pool trim check's ends the first upgraded tick.
        expect(patchIds(history)).toEqual([
          INSPECTION_TRACKING_PATCH,
          BOUNDED_STALLS_PATCH,
          AUTO_UNBLOCK_ON_NEW_FINGERPRINT_PATCH,
          GOLDEN_RAM_PATCH,
          GOLDEN_RAM_RENEWAL_PATCH,
          GOLDEN_RAM_PREFLIGHT_PATCH,
          RAM_TRIM_PATCH,
          RAM_TRIM_ON_FULL_PATCH,
        ]);
        await Worker.runReplayHistory(
          { workflowBundle: await workflowBundleFor(WORKFLOWS) },
          history,
        );
        await handle.terminate("Test complete");
      },
    );
  } finally {
    await environment.teardown();
  }
}, 120_000);

test("a RAM claim that cannot be made ready yields the tick to the NVMe golden refresh", async () => {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  const submitted: MaintenanceRequest[] = [];
  const calls: string[] = [];
  const repo = {
    inspectCiMaintenance: (): MaintenanceObservation => ({
      enabled: true,
      busy: false,
      pending: null,
      candidates: [{ ...nvmeCandidate, fingerprint: "golden-v2" }],
    }),
    submitCiMaintenance: (request: MaintenanceRequest) => {
      submitted.push(request);
      return 60;
    },
  };
  const infra = {
    ...idleRamPoolTrim,
    inspectCiWorkspaceGoldenRam: () => {
      calls.push("inspect ram");
      return ramCandidate(POOL_A);
    },
    ensureCiWorkspaceGoldenRamClaim: () => {
      calls.push("ensure ram claim");
      throw new Error("The RAM pool is not ONLINE");
    },
  };
  try {
    await withWorkers(
      environment,
      { workflowsPath: WORKFLOWS, repo, infra },
      async () => {
        // The last request was the NVMe golden, so the RAM seed sorts first.
        const handle = await environment.client.workflow.start(
          "runCiMaintenanceCoordinator",
          {
            workflowId: `maintenance-golden-ram-claim-${crypto.randomUUID()}`,
            taskQueue: TASK_QUEUES.WORKFLOWS,
            args: [
              {
                ...initialMaintenanceState(),
                lastKind: "workspace-golden",
                completed: { "workspace-golden-ram": "earlier@pool" },
              },
            ],
          },
        );
        try {
          await vi.waitFor(() => expect(submitted).toHaveLength(1), {
            timeout: 20_000,
          });
          expect(submitted[0]).toMatchObject({
            kind: "workspace-golden",
            fingerprint: "golden-v2",
          });
          expect(calls).toEqual(["inspect ram", "ensure ram claim"]);
          await vi.waitFor(
            async () => {
              const description = await handle.describe();
              expect(description.memo?.["ciMaintenance"]).toMatchObject({
                observation:
                  "RAM golden workspace claim is not ready; other maintenance continues",
              });
            },
            { timeout: 20_000 },
          );
          await Worker.runReplayHistory(
            { workflowBundle: await workflowBundleFor(WORKFLOWS) },
            await handle.fetchHistory(),
          );
        } finally {
          await handle.terminate("Test complete");
        }
      },
    );
  } finally {
    await environment.teardown();
  }
}, 120_000);

test.each([
  { reason: "NVMe golden refresh is due", retainedSelection: true },
  {
    reason: "RAM golden snapshot still used by a Bound claim",
    retainedSelection: false,
  },
])(
  "a deferred RAM seed coalesces the latest verified source without spending a retry ($reason)",
  async ({ reason, retainedSelection }) => {
    const environment = await TestWorkflowEnvironment.createTimeSkipping();
    const submitted: MaintenanceRequest[] = [];
    const preflights: GoldenRamSeedPreflight[] = [];
    const observation: MaintenanceObservation = {
      enabled: true,
      busy: false,
      pending: null,
      candidates: [{ ...nvmeCandidate, fingerprint: "golden-v2" }],
    };
    const repo = {
      inspectCiMaintenance: () => structuredClone(observation),
      submitCiMaintenance: (request: MaintenanceRequest) => {
        submitted.push(request);
        return 70;
      },
    };
    const nextSnapshot = "ci-workspace-golden-cccccccccccc-33333333";
    let ram = ramCandidate(POOL_A);
    const infra = {
      ...idleRamPoolTrim,
      publishCiWorkspaceGoldenSnapshot: () => {
        ram = { ...ram, fingerprint: `${nextSnapshot}@${POOL_A}` };
        return { snapshot: nextSnapshot, deleted: [] };
      },
      inspectCiWorkspaceGoldenRam: () => ram,
      ensureCiWorkspaceGoldenRamClaim: () => ({
        poolGuid: POOL_A,
        action: "kept",
      }),
      prepareCiWorkspaceGoldenRamSeed: (preflight: GoldenRamSeedPreflight) => {
        preflights.push(preflight);
        return preflights.length === 1
          ? {
              status: "deferred",
              reason,
              ...(retainedSelection ? { retainedSelection: true } : {}),
            }
          : { status: "ready", deleted: [] };
      },
    };
    try {
      await withWorkers(
        environment,
        { workflowsPath: WORKFLOWS, repo, infra },
        async () => {
          const handle = await environment.client.workflow.start(
            "runCiMaintenanceCoordinator",
            {
              workflowId: `maintenance-golden-ram-renewal-${crypto.randomUUID()}`,
              taskQueue: TASK_QUEUES.WORKFLOWS,
              args: [
                {
                  ...initialMaintenanceState(),
                  lastKind: "workspace-golden",
                },
              ],
            },
          );
          try {
            await vi.waitFor(() => expect(submitted).toHaveLength(1), {
              timeout: 20_000,
            });
            expect(submitted[0]?.kind).toBe("workspace-golden");
            await vi.waitFor(async () => {
              const execution = await handle.describe();
              const memo = execution.memo?.["ciMaintenance"];
              expect(memo).toMatchObject({
                observation: `RAM golden workspace seed deferred: ${reason}`,
              });
              if (retainedSelection)
                expect(memo).toHaveProperty("ramSeedYieldedPoolGuid", POOL_A);
              else expect(memo).not.toHaveProperty("ramSeedYieldedPoolGuid");
              expect(memo).not.toHaveProperty(
                "workRetries.workspace-golden-ram",
              );
            });
            // New inputs arrive while the refresh is running. The next turn
            // must still reseed the latest selection and cannot yield forever.
            const newerSource = "d".repeat(40);
            observation.pending = {
              number: 70,
              source: SOURCE,
              status: "success",
              deferred: false,
            };
            observation.candidates = [
              {
                ...nvmeCandidate,
                source: newerSource,
                fingerprint: "golden-v3",
              },
            ];
            ram = { ...ram, source: newerSource };
            await handle.signal("maintenanceTick");
            await vi.waitFor(() => expect(submitted).toHaveLength(2), {
              timeout: 20_000,
            });
            expect(submitted[1]).toMatchObject({
              kind: "workspace-golden-ram",
              source: newerSource,
              fingerprint: `${nextSnapshot}@${POOL_A}`,
            });
            expect(preflights).toEqual([
              {
                allowDeferral: true,
                refreshDue: true,
                fingerprint: ramCandidate(POOL_A).fingerprint,
              },
              {
                allowDeferral: !retainedSelection,
                refreshDue: true,
                fingerprint: `${nextSnapshot}@${POOL_A}`,
              },
            ]);
            await Worker.runReplayHistory(
              { workflowBundle: await workflowBundleFor(WORKFLOWS) },
              await handle.fetchHistory(),
            );
          } finally {
            await handle.terminate("Test complete");
          }
        },
      );
    } finally {
      await environment.teardown();
    }
  },
  120_000,
);
