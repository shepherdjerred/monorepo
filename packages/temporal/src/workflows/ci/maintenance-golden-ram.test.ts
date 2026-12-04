import { expect, test, vi } from "vitest";
import type { WorkflowHandle } from "@temporalio/client";
import { defaultPayloadConverter } from "@temporalio/common";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker, type WorkerOptions } from "@temporalio/worker";
import {
  initialMaintenanceState,
  type MaintenanceCandidate,
  type MaintenanceObservation,
  type MaintenanceRequest,
} from "#shared/ci-maintenance.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { GOLDEN_RAM_PATCH } from "./maintenance.ts";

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
type Activities = NonNullable<WorkerOptions["activities"]>;

/** Runs a Workflow worker beside fake repo-automation and infra Activities. */
async function withWorkers<T>(
  environment: TestWorkflowEnvironment,
  options: {
    workflowsPath: string;
    repo: Activities;
    infra: Activities;
  },
  run: () => Promise<T>,
): Promise<T> {
  const connection = environment.nativeConnection;
  const workflows = await Worker.create({
    connection,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowsPath: options.workflowsPath,
    // No sticky cache, so the next worker picks the execution up at once.
    maxCachedWorkflows: 0,
  });
  const repo = await Worker.create({
    connection,
    taskQueue: TASK_QUEUES.REPO_AUTOMATION,
    activities: options.repo,
  });
  const infra = await Worker.create({
    connection,
    taskQueue: TASK_QUEUES.INFRA,
    activities: options.infra,
  });
  return workflows.runUntil(repo.runUntil(infra.runUntil(run())));
}

type History = Awaited<ReturnType<WorkflowHandle["fetchHistory"]>>;

function patchIds(history: History): unknown[] {
  return (history.events ?? []).flatMap((event) => {
    const marker = event.markerRecordedEventAttributes;
    return marker?.markerName === "core_patch"
      ? (marker.details?.["patch-data"]?.payloads ?? []).map(
          (payload) =>
            defaultPayloadConverter.fromPayload<{ id: unknown }>(payload).id,
        )
      : [];
  });
}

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
    await Worker.runReplayHistory({ workflowsPath: WORKFLOWS }, recorded);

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
        ]);

        // The seed succeeds: its claim is snapshotted and selected.
        observation.pending = {
          number: 52,
          source: SOURCE,
          status: "success",
          deferred: false,
        };
        await handle.signal("maintenanceTick");
        await vi.waitFor(async () =>
          expect(await memo()).toMatchObject({
            completed: {
              "workspace-golden": "golden-v1",
              "workspace-golden-ram": `${NVME_SNAPSHOT}@${POOL_A}`,
            },
            goldenRamSnapshot: null,
            pending: null,
          }),
        );
        expect(calls).toContain(`publish ram ${NVME_SNAPSHOT}@${POOL_A}`);
        // The same fingerprint again is not seeded twice.
        expect(submitted).toHaveLength(2);

        // A reboot recreates the pool with a new GUID: seed it again.
        observation.pending = null;
        ram = ramCandidate(POOL_B);
        await handle.signal("maintenanceTick");
        await vi.waitFor(() => expect(submitted).toHaveLength(3));
        expect(submitted[2]?.fingerprint).toBe(`${NVME_SNAPSHOT}@${POOL_B}`);

        const history = await handle.fetchHistory();
        // The RAM kind's marker follows #5489's, which the takeover replays.
        expect(patchIds(history)).toEqual([
          INSPECTION_TRACKING_PATCH,
          BOUNDED_STALLS_PATCH,
          GOLDEN_RAM_PATCH,
        ]);
        await Worker.runReplayHistory({ workflowsPath: WORKFLOWS }, history);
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
          await vi.waitFor(async () => {
            const description = await handle.describe();
            expect(description.memo?.["ciMaintenance"]).toMatchObject({
              observation:
                "RAM golden workspace claim is not ready; other maintenance continues",
            });
          });
          await Worker.runReplayHistory(
            { workflowsPath: WORKFLOWS },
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
