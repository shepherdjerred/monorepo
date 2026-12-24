import { beforeEach, describe, expect, test, vi } from "vitest";
import { RecipeDefinitionSchema } from "@shepherdjerred/delivery/model-contract";
import { deliveryOperationId } from "@shepherdjerred/delivery/operation-id";
import { parseSelectedPrunes } from "homelab/scripts/argocd/argocd-selected-prunes.ts";
import { argoApplication } from "#lib/delivery/model/step-testing.ts";
import {
  definition,
  temporal,
} from "#lib/delivery/workers/model-worker-fixture.ts";
import type { RetiredHostPrune } from "#lib/delivery/workers/worker-prune.ts";
import { register } from "#observability/metrics.ts";
import type * as Activity from "@temporalio/activity";
import type * as ArgoClient from "#lib/delivery/argo-client.ts";
import type * as Argocd from "#activities/delivery/argocd.ts";
import type * as WorkerPrune from "#lib/delivery/workers/worker-prune.ts";
import type * as Stages from "./stages.ts";

/**
 * The sync step of a worker Application whose obsolete objects mix a proven
 * retired host with an unrelated one. Argo is a journal: `reads` are the
 * Application's successive states, `commands` the guarded commands requested.
 */
const state = vi.hoisted(() => {
  const commands: string[][] = [];
  const reads: unknown[] = [];
  const logs: { level: string; message: string; fields: unknown }[] = [];
  const stages: { status: string; receipt: unknown }[] = [];
  const decision: { value: unknown; error: string } = {
    value: null,
    error: "",
  };
  return {
    commands,
    reads,
    logs,
    stages,
    decision,
    failPrune: "",
    owned: true,
  };
});
vi.mock("@temporalio/activity", async (importOriginal) => {
  return {
    ...(await importOriginal<typeof Activity>()),
    Context: {
      current: () => ({
        cancellationSignal: new AbortController().signal,
        heartbeat: vi.fn(),
        log: {
          info: (message: string, fields: unknown) => {
            state.logs.push({ level: "info", message, fields });
          },
          warn: (message: string, fields: unknown) => {
            state.logs.push({ level: "warn", message, fields });
          },
        },
      }),
    },
  };
});
vi.mock("#lib/delivery/argo-client.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof ArgoClient>()),
  getArgoApplication: () =>
    Promise.resolve(
      state.reads.length > 1 ? state.reads.shift() : state.reads[0],
    ),
}));
vi.mock("#activities/delivery/argocd.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof Argocd>()),
  argoRequest: () => Promise.resolve(null),
  runGuardedArgoCommand: (args: string[]) => {
    state.commands.push(args);
    return state.failPrune !== "" && args.includes("--prune-selected")
      ? Promise.reject(new Error(state.failPrune))
      : Promise.resolve();
  },
}));
vi.mock("#lib/delivery/stateless-prune.ts", () => ({
  statelessObjectSyncPrunes: () => Promise.resolve(false),
}));
vi.mock("#lib/delivery/workers/worker-prune.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof WorkerPrune>()),
  provenRetiredHostPrunes: () =>
    state.decision.error === ""
      ? Promise.resolve(state.decision.value)
      : Promise.reject(new Error(state.decision.error)),
}));
vi.mock("./stages.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof Stages>()),
  recordStage: (
    _current: unknown,
    _key: string,
    status: string,
    receipt: unknown,
  ) => {
    state.stages.push({ status, receipt });
    return Promise.resolve();
  },
  requireOwned: () =>
    state.owned
      ? Promise.resolve(temporal([]))
      : Promise.reject(new Error("no longer owns its environment")),
}));

const { sync } = await import("./kubernetes.ts");

const HOST = "delivery-wf-retained-0123456789ab";
const selected = [
  {
    group: "apps",
    kind: "Deployment",
    namespace: "temporal",
    name: `temporal-${HOST}`,
    uid: "uid-deployment",
  },
  {
    group: "",
    kind: "ServiceAccount",
    namespace: "temporal",
    name: HOST,
    uid: "uid-account",
  },
];
const UNRELATED = {
  reason: "not-a-retained-host-object",
  objects: 1,
  example: "/ConfigMap temporal-freshrss-manifest",
} as const;
const mixed: RetiredHostPrune = {
  selected,
  pending: { retainedHost: 2, other: 1 },
  refused: [UNRELATED],
};

const current = temporal([]);
const requestId = deliveryOperationId(current.deployment.id);

function recipe() {
  const parsed = RecipeDefinitionSchema.parse(definition);
  if (parsed.kind !== "kubernetes-application")
    throw new Error("temporal is a Kubernetes application recipe");
  return parsed;
}

/** The Application after this deployment's operation `id` ended in `phase`. */
function operated(id: string, phase = "Succeeded") {
  const synced = argoApplication(current, recipe(), true);
  return {
    ...synced,
    status: {
      ...synced.status,
      operationState: {
        ...synced.status.operationState,
        phase,
        operation: {
          info: [
            { name: "ci.sjer.red/request-id", value: requestId },
            { name: "ci.sjer.red/operation-id", value: id },
          ],
        },
      },
    },
  };
}

const unsynced = argoApplication(current, recipe(), false);

async function pendingMetric(owner: string) {
  const metric = await register
    .getSingleMetric("delivery_worker_prune_pending_objects")
    ?.get();
  return metric?.values.find(
    ({ labels }) =>
      labels["application"] === "temporal" && labels["owner"] === owner,
  )?.value;
}

beforeEach(() => {
  state.commands.length = 0;
  state.logs.length = 0;
  state.stages.length = 0;
  state.failPrune = "";
  state.owned = true;
  state.decision = { value: mixed, error: "" };
  state.reads = [unsynced, operated("full"), operated("prune")];
});

describe("pruning retired worker hosts after an owned sync", () => {
  test("a mixed Application gets a full unpruned sync, then one prune of only the proven objects", async () => {
    await sync(current, recipe(), "step-sync");

    expect(state.commands).toHaveLength(2);
    const [full, prune] = state.commands;
    expect(full).not.toContain("--prune");
    expect(full).not.toContain("--prune-selected");
    expect(prune).not.toContain("--prune");
    // Same request and revision, so recovery still finds this deployment's.
    expect(prune?.slice(0, 6)).toEqual(full?.slice(0, 6));
    expect(prune?.slice(0, 6)).toEqual([
      "sync-managed",
      "temporal",
      "--revision",
      "1.0.0",
      "--request-id",
      requestId,
    ]);
    const flag = prune?.indexOf("--prune-selected") ?? -1;
    expect(parseSelectedPrunes(prune?.[flag + 1] ?? "")).toEqual(selected);

    expect(state.logs).toContainEqual({
      level: "info",
      message: "Obsolete worker objects stay prune-pending",
      fields: {
        application: "temporal",
        pending: mixed.pending,
        selected: 2,
        refused: [UNRELATED],
      },
    });
    expect(await pendingMetric("retained-host")).toBe(0);
    expect(await pendingMetric("other")).toBe(1);
    expect(state.stages.at(-1)).toMatchObject({
      status: "succeeded",
      receipt: {
        evidence: [
          { summary: expect.stringContaining("Owned operation prune synced") },
          {
            summary: expect.stringContaining(
              "after full sync full: 1 Deployment, 1 ServiceAccount",
            ),
          },
        ],
      },
    });
  });

  test("requests nothing more when no host is proven, and logs why", async () => {
    state.decision.value = {
      ...mixed,
      selected: [],
    } satisfies RetiredHostPrune;
    await sync(current, recipe(), "step-sync");
    expect(state.commands).toHaveLength(1);
    expect(state.logs).toHaveLength(1);
    expect(await pendingMetric("retained-host")).toBe(2);
    expect(state.stages.at(-1)?.status).toBe("succeeded");
  });

  test("a proof that cannot finish prunes nothing and keeps the accepted sync", async () => {
    state.decision.error = "Argo API returned HTTP 502";
    await sync(current, recipe(), "step-sync");
    expect(state.commands).toHaveLength(1);
    expect(state.logs).toMatchObject([
      {
        level: "warn",
        fields: {
          reason: "proof-failed",
          message: "Argo API returned HTTP 502",
        },
      },
    ]);
    expect(state.stages.at(-1)?.status).toBe("succeeded");
  });

  test("a prune refused before Argo accepted it keeps the accepted sync", async () => {
    state.failPrune = "Selected prune changed after its proof";
    state.reads = [unsynced, operated("full")];
    await sync(current, recipe(), "step-sync");
    expect(state.logs.at(-1)).toMatchObject({
      level: "warn",
      fields: { reason: "refused-before-any-operation" },
    });
    expect(await pendingMetric("retained-host")).toBe(2);
    expect(state.stages.at(-1)?.status).toBe("succeeded");
  });

  test.each([
    ["is still pending", { ...operated("full"), operation: { info: [] } }],
    ["succeeded unseen", operated("prune")],
    ["is still running", operated("prune", "Running")],
  ])(
    "a failed prune command whose operation %s fails the step",
    async (_label, after) => {
      state.failPrune = "the prune command lost its answer";
      state.reads = [unsynced, operated("full"), after];
      await expect(sync(current, recipe(), "step-sync")).rejects.toThrow(
        "the prune command lost its answer",
      );
      expect(state.stages.map(({ status }) => status)).toEqual(["running"]);
    },
  );

  test("a prune operation that failed in Argo fails the step", async () => {
    state.failPrune = "Sync operation Failed for temporal";
    state.reads = [unsynced, operated("full"), operated("prune", "Failed")];
    await expect(sync(current, recipe(), "step-sync")).rejects.toThrow(
      /ended Failed/u,
    );
  });
});
