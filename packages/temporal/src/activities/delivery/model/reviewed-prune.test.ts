import { beforeEach, describe, expect, test, vi } from "vitest";
import {
  SELECTED_PRUNE_LIMIT,
  parseSelectedPrunes,
} from "homelab/scripts/argocd/argocd-selected-prunes.ts";
import type { DeploymentDetail } from "@shepherdjerred/delivery/contract";
import type * as Argocd from "#activities/delivery/argocd.ts";
import type * as Stages from "./stages.ts";

const state = vi.hoisted(() => {
  const commands: string[][] = [];
  const managedItems: {
    group?: string;
    kind: string;
    namespace?: string;
    name: string;
  }[] = [];
  return { commands, managedItems, ownershipChecks: 0 };
});

vi.mock("#activities/delivery/argocd.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof Argocd>()),
  argoRequest: () => Promise.resolve({ items: state.managedItems }),
  runGuardedArgoCommand: (args: string[]) => {
    state.commands.push(args);
    return Promise.resolve();
  },
}));

vi.mock("./stages.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof Stages>()),
  requireOwned: () => {
    state.ownershipChecks += 1;
    return Promise.resolve();
  },
}));

const { pruneReviewedObjects } = await import("./retired-host-prune.ts");

const rendered = {
  name: "temporal",
  revision: "2.0.0-1031570",
};

function makeTarget(index: number) {
  return {
    group: "apps",
    kind: "Deployment",
    namespace: "temporal",
    name: `temporal-delivery-wf-retained-${index.toString(16).padStart(12, "0")}`,
    uid: `uid-${index.toString()}`,
  };
}

function makeCurrent(
  pruneSelected: DeploymentDetail["deployment"]["pruneSelected"],
) {
  return {
    deployment: {
      id: "dep-reviewed-1",
      pruneSelected,
    },
  };
}

describe("pruneReviewedObjects", () => {
  beforeEach(() => {
    state.commands = [];
    state.managedItems = [];
    state.ownershipChecks = 0;
  });

  test("returns null when deployment has no reviewed prune list", async () => {
    const result = await pruneReviewedObjects({
      current: makeCurrent(null),
      rendered,
      requestId: "req-1",
      operationId: "op-1",
      resumed: false,
      timeoutSeconds: 600,
    });
    expect(result).toBeNull();
    expect(state.commands).toEqual([]);
  });

  test("chunks lists above SELECTED_PRUNE_LIMIT into sequential --prune-selected calls", async () => {
    const targets = Array.from({ length: SELECTED_PRUNE_LIMIT + 5 }, (_, i) =>
      makeTarget(i),
    );
    const result = await pruneReviewedObjects({
      current: makeCurrent(targets),
      rendered,
      requestId: "req-chunked",
      operationId: "op-sync",
      resumed: false,
      timeoutSeconds: 900,
    });
    expect(state.commands).toHaveLength(2);
    expect(state.ownershipChecks).toBe(2);
    const firstArgIndex = state.commands[0]?.indexOf("--prune-selected") ?? -1;
    const secondArgIndex = state.commands[1]?.indexOf("--prune-selected") ?? -1;
    const firstBatch = parseSelectedPrunes(
      state.commands[0]?.[firstArgIndex + 1] ?? "[]",
    );
    const secondBatch = parseSelectedPrunes(
      state.commands[1]?.[secondArgIndex + 1] ?? "[]",
    );
    expect(firstBatch).toHaveLength(SELECTED_PRUNE_LIMIT);
    expect(secondBatch).toHaveLength(5);
    expect(result?.kind).toBe("reconciliation");
    expect(result?.summary).toContain("205 reviewed obsolete objects");
    expect(result?.summary).toContain("2 batch(es)");
  });

  test("on resumed attempt, skips targets already absent from Argo managed resources", async () => {
    const first = makeTarget(1);
    const second = makeTarget(2);
    state.managedItems = [
      {
        group: "apps",
        kind: "Deployment",
        namespace: "temporal",
        name: second.name,
      },
    ];
    const result = await pruneReviewedObjects({
      current: makeCurrent([first, second]),
      rendered,
      requestId: "req-resumed",
      operationId: "op-sync",
      resumed: true,
      timeoutSeconds: 600,
    });
    expect(state.commands).toHaveLength(1);
    const idx = state.commands[0]?.indexOf("--prune-selected") ?? -1;
    const pruned = parseSelectedPrunes(state.commands[0]?.[idx + 1] ?? "[]");
    expect(pruned).toEqual([second]);
    expect(result?.summary).toContain("1 reviewed obsolete objects");
  });
});
