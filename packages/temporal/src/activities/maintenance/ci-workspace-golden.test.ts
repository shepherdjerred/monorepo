import * as k8s from "@kubernetes/client-node";
import { expect, test } from "vitest";
import { model } from "#lib/k8s-model.ts";
import {
  CI_WORKSPACE_VOLUME_BYTES,
  CI_WORKSPACE_VOLUME_SIZE,
  goldenSnapshotName,
  planGoldenPrune,
  publishGoldenSnapshot,
  quantityBytes,
  RAM_GOLDEN,
  snapshotsReferencedBy,
  type CiWorkspaceGoldenClient,
  type GoldenSnapshot,
} from "./ci-workspace-golden.ts";

const request = {
  kind: "workspace-golden" as const,
  source: "abcdef0123456789".padEnd(40, "0"),
  fingerprint: "golden-v1",
  frozen: false,
  requestId: "12345678-aaaa-bbbb-cccc-dddddddddddd",
  pipeline: 7,
};

function snapshot(
  name: string,
  day: number,
  extra: Partial<GoldenSnapshot> = {},
) {
  return {
    name,
    createdAt: new Date(Date.UTC(2026, 9, day)),
    ready: true,
    error: undefined,
    deleting: false,
    restoreBytes: CI_WORKSPACE_VOLUME_BYTES,
    ...extra,
  };
}

function fakeClient(
  polls: (GoldenSnapshot | null)[],
  existing: GoldenSnapshot[],
  claim: { capacity?: number | undefined; selected?: string } = {},
) {
  const calls: string[] = [];
  const client: CiWorkspaceGoldenClient = {
    claimCapacityBytes: () =>
      Promise.resolve(
        "capacity" in claim ? claim.capacity : CI_WORKSPACE_VOLUME_BYTES,
      ),
    selectedSnapshot: () => Promise.resolve(claim.selected),
    createSnapshot: (name, source) => {
      calls.push(`create ${name} ${source}`);
      return Promise.resolve();
    },
    getSnapshot: () => Promise.resolve(polls.shift() ?? null),
    listSnapshots: () => Promise.resolve(existing),
    referencedSnapshots: () => {
      calls.push("list claims");
      return Promise.resolve(new Set<string>());
    },
    deleteSnapshot: (name) => {
      calls.push(`delete ${name}`);
      return Promise.resolve();
    },
    selectSnapshot: (name) => {
      calls.push(`select ${name}`);
      return Promise.resolve();
    },
  };
  return { client, calls };
}

const snapshotSource = (name: string) => ({
  apiGroup: "snapshot.storage.k8s.io",
  kind: "VolumeSnapshot",
  name,
});

const claim = (
  phase: string | undefined,
  source: { kind: string; name: string; apiGroup?: string },
  field: "dataSource" | "dataSourceRef" = "dataSource",
) =>
  model(k8s.V1PersistentVolumeClaim, {
    spec: model(
      k8s.V1PersistentVolumeClaimSpec,
      field === "dataSource"
        ? { dataSource: model(k8s.V1TypedLocalObjectReference, source) }
        : { dataSourceRef: model(k8s.V1TypedObjectReference, source) },
    ),
    ...(phase === undefined
      ? {}
      : { status: model(k8s.V1PersistentVolumeClaimStatus, { phase }) }),
  });

test("claims that are Pending, Bound or not yet given a phase reference the snapshots they clone", () => {
  expect(
    [
      ...snapshotsReferencedBy([
        claim("Pending", snapshotSource("ci-workspace-golden-ram-a")),
        claim(
          "Bound",
          snapshotSource("ci-workspace-golden-ram-b"),
          "dataSourceRef",
        ),
        claim(undefined, snapshotSource("ci-workspace-golden-ram-c")),
        // A claim that lost its volume is provisioned from nothing any more.
        claim("Lost", snapshotSource("ci-workspace-golden-ram-d")),
        // Not a snapshot source.
        claim("Pending", { kind: "PersistentVolumeClaim", name: "other" }),
        claim("Pending", {
          apiGroup: "example.com",
          kind: "VolumeSnapshot",
          name: "foreign",
        }),
        model(k8s.V1PersistentVolumeClaim, {
          spec: model(k8s.V1PersistentVolumeClaimSpec, {}),
        }),
      ]),
    ].toSorted(),
  ).toEqual([
    "ci-workspace-golden-ram-a",
    "ci-workspace-golden-ram-b",
    "ci-workspace-golden-ram-c",
  ]);
});

test("pruning never deletes a snapshot a claim still references", () => {
  const snapshots = [
    snapshot("ci-workspace-golden-ram-a", 1),
    snapshot("ci-workspace-golden-ram-b", 2),
    snapshot("ci-workspace-golden-ram-c", 3),
    snapshot("ci-workspace-golden-ram-d", 4),
  ];
  // The selected snapshot and its predecessor are kept either way.
  expect(
    planGoldenPrune(snapshots, "ci-workspace-golden-ram-d", RAM_GOLDEN),
  ).toEqual(["ci-workspace-golden-ram-b", "ci-workspace-golden-ram-a"]);
  expect(
    planGoldenPrune(
      snapshots,
      "ci-workspace-golden-ram-d",
      RAM_GOLDEN,
      new Set(["ci-workspace-golden-ram-a"]),
    ),
  ).toEqual(["ci-workspace-golden-ram-b"]);
});

test("a retried request resumes the same snapshot name", () => {
  expect(goldenSnapshotName(request)).toBe(
    "ci-workspace-golden-abcdef012345-12345678",
  );
});

test("pruning keeps the selected snapshot and its newest predecessor", () => {
  const snapshots = [
    snapshot("ci-workspace-golden-a", 1),
    snapshot("ci-workspace-golden-b", 2),
    snapshot("ci-workspace-golden-c", 3),
    snapshot("ci-workspace-golden-d", 4),
    snapshot("ci-workspace-golden-old", 0, { deleting: true }),
    snapshot("unrelated-snapshot", 0),
  ];
  expect(planGoldenPrune(snapshots, "ci-workspace-golden-d")).toEqual([
    "ci-workspace-golden-b",
    "ci-workspace-golden-a",
  ]);
});

test("a snapshot is selected only once ready, then superseded ones are deleted", async () => {
  const name = goldenSnapshotName(request);
  const { client, calls } = fakeClient(
    [snapshot(name, 5, { ready: false }), snapshot(name, 5)],
    [
      snapshot("ci-workspace-golden-previous", 4),
      snapshot("ci-workspace-golden-older", 3),
      snapshot(name, 5),
    ],
  );
  const waits: number[] = [];
  const result = await publishGoldenSnapshot(client, request, (ms) => {
    waits.push(ms);
    return Promise.resolve();
  });
  expect(waits).toHaveLength(1);
  expect(calls).toEqual([
    `create ${name} ${request.source}`,
    `select ${name}`,
    "delete ci-workspace-golden-older",
  ]);
  expect(result).toEqual({
    snapshot: name,
    deleted: ["ci-workspace-golden-older"],
  });
});

test("a failed or vanished snapshot is never selected", async () => {
  const name = goldenSnapshotName(request);
  const failed = fakeClient(
    [snapshot(name, 5, { ready: false, error: "zfs snapshot failed" })],
    [],
  );
  await expect(
    publishGoldenSnapshot(failed.client, request, () => Promise.resolve()),
  ).rejects.toThrow("zfs snapshot failed");
  expect(failed.calls.some((call) => call.startsWith("select"))).toBe(false);
  const vanished = fakeClient([null], []);
  await expect(
    publishGoldenSnapshot(vanished.client, request, () => Promise.resolve()),
  ).rejects.toThrow("disappeared");
  expect(vanished.calls.some((call) => call.startsWith("select"))).toBe(false);
});

test("a wrong-size snapshot is never selected, and is replaced unless selected", async () => {
  const name = goldenSnapshotName(request);
  // An unresized 32Gi snapshot does not match a 64Gi workspace claim.
  const oversized = fakeClient(
    [snapshot(name, 5, { restoreBytes: quantityBytes("32Gi") })],
    [],
  );
  await expect(
    publishGoldenSnapshot(oversized.client, request, () => Promise.resolve()),
  ).rejects.toThrow("not the 68719476736 every workspace requests");
  expect(oversized.calls).toEqual([
    `create ${name} ${request.source}`,
    `delete ${name}`,
  ]);
  const selected = fakeClient(
    [snapshot(name, 5, { restoreBytes: undefined })],
    [],
    { selected: name },
  );
  await expect(
    publishGoldenSnapshot(selected.client, request, () => Promise.resolve()),
  ).rejects.toThrow("restores undefined bytes");
  expect(selected.calls).toEqual([`create ${name} ${request.source}`]);
  const deleting = fakeClient([snapshot(name, 5, { deleting: true })], []);
  await expect(
    publishGoldenSnapshot(deleting.client, request, () => Promise.resolve()),
  ).rejects.toThrow("still being deleted");
});

test("an unresized golden claim is not snapshotted", async () => {
  for (const capacity of [quantityBytes("30Gi"), undefined]) {
    const growing = fakeClient([], [], { capacity });
    await expect(
      publishGoldenSnapshot(growing.client, request, () => Promise.resolve()),
    ).rejects.toThrow("waiting for it to resize");
    expect(growing.calls).toEqual([]);
  }
});

test("restore sizes parse binary and decimal quantities and reject others", () => {
  expect(quantityBytes("64Gi")).toBe(CI_WORKSPACE_VOLUME_BYTES);
  expect(quantityBytes("32G")).toBe(32_000_000_000);
  expect(quantityBytes("1024")).toBe(1024);
  expect(() => quantityBytes("1.5Gi")).toThrow("Unsupported");
});

test("the NVMe golden parameter and pruning are unchanged by the RAM golden", async () => {
  const name = goldenSnapshotName(request);
  const selected: unknown[] = [];
  const { client, calls } = fakeClient(
    [snapshot(name, 5)],
    [
      snapshot("ci-workspace-golden-previous", 4),
      snapshot("ci-workspace-golden-older", 3),
      // RAM snapshots extend the NVMe prefix; NVMe pruning never sees them.
      snapshot("ci-workspace-golden-ram-0123456789ab-cccccccc", 2),
      snapshot(name, 5),
    ],
  );
  client.selectSnapshot = (snapshotName, _source, data) => {
    calls.push(`select ${snapshotName}`);
    selected.push(data);
    return Promise.resolve();
  };
  await expect(
    publishGoldenSnapshot(client, request, () => Promise.resolve()),
  ).resolves.toEqual({
    snapshot: name,
    deleted: ["ci-workspace-golden-older"],
  });
  expect(selected).toEqual([
    { snapshot: name, restoreSize: CI_WORKSPACE_VOLUME_SIZE },
  ]);
  expect(
    planGoldenPrune(
      [
        snapshot("ci-workspace-golden-ram-a", 1),
        snapshot("ci-workspace-golden-ram-b", 2),
      ],
      "ci-workspace-golden-d",
    ),
  ).toEqual([]);
});
