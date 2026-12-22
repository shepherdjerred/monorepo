import { describe, expect, test } from "vitest";
import {
  datasetName,
  type VolumeClaim,
  type ZfsVolume,
} from "./zfs-openebs.ts";
import {
  normalizeRecordsize,
  planPostgresRecordsize,
  TARGET_RECORDSIZE,
} from "./zfs-pg-recordsize.ts";

function volume(
  name: string,
  overrides: {
    node?: string;
    pool?: string;
    recordsize?: string;
    state?: string;
    volumeType?: string;
    deleting?: boolean;
  } = {},
): ZfsVolume {
  return {
    metadata: {
      name,
      ...(overrides.deleting === true
        ? { deletionTimestamp: "2026-12-21T00:00:00Z" }
        : {}),
    },
    spec: {
      ownerNodeID: overrides.node ?? "torvalds",
      poolName: overrides.pool ?? "zfspv-pool-nvme",
      volumeType: overrides.volumeType ?? "DATASET",
      ...(overrides.recordsize === undefined
        ? {}
        : { recordsize: overrides.recordsize }),
    },
    status: { state: overrides.state ?? "Ready" },
  };
}

describe("planPostgresRecordsize", () => {
  test("selects only live production PostgreSQL torvalds NVMe datasets not yet at 16k", () => {
    const volumes = [
      volume("pvc-temporal", { recordsize: "128k" }),
      volume("pvc-grafana-unset"),
      volume("pvc-already-16k", { recordsize: "16k" }),
      volume("pvc-cr-16k-live-128k", { recordsize: "16k" }),
      volume("pvc-rehearsal", { recordsize: "128k" }),
      volume("pvc-recovery", { recordsize: "128k" }),
      volume("pvc-released", { recordsize: "128k" }),
      volume("pvc-non-pg", { recordsize: "128k" }),
      volume("pvc-liskov", { node: "liskov", recordsize: "128k" }),
      volume("pvc-hdd", { pool: "zfspv-pool-hdd", recordsize: "128k" }),
      volume("pvc-pending", { recordsize: "128k", state: "Pending" }),
      volume("pvc-deleting", { recordsize: "128k", deleting: true }),
      volume("pvc-zvol", { recordsize: "128k", volumeType: "ZVOL" }),
      volume("pvc-missing", { recordsize: "128k" }),
    ];

    const claims = new Map<string, VolumeClaim>([
      [
        "pvc-temporal",
        {
          namespace: "temporal",
          name: "pgdata-temporal-postgresql-0",
          phase: "Bound",
        },
      ],
      [
        "pvc-grafana-unset",
        {
          namespace: "prometheus",
          name: "pgdata-grafana-postgresql-0",
          phase: "Bound",
        },
      ],
      [
        "pvc-already-16k",
        {
          namespace: "test-engine",
          name: "pgdata-test-engine-postgresql-0",
          phase: "Bound",
        },
      ],
      [
        "pvc-cr-16k-live-128k",
        {
          namespace: "tracker",
          name: "pgdata-tracker-postgresql-0",
          phase: "Bound",
        },
      ],
      [
        "pvc-rehearsal",
        {
          namespace: "pg18-rehearsal-temporal",
          name: "pgdata-temporal-postgresql-0",
          phase: "Bound",
        },
      ],
      [
        "pvc-recovery",
        {
          namespace: "ops-recovery-experiments",
          name: "pgdata-experiments-postgresql-0",
          phase: "Bound",
        },
      ],
      [
        "pvc-released",
        {
          namespace: "old-app",
          name: "pgdata-old-app-postgresql-0",
          phase: "Released",
        },
      ],
      [
        "pvc-non-pg",
        {
          namespace: "loki",
          name: "storage-loki-0",
          phase: "Bound",
        },
      ],
      [
        "pvc-liskov",
        {
          namespace: "temporal",
          name: "pgdata-temporal-postgresql-0",
          phase: "Bound",
        },
      ],
      [
        "pvc-hdd",
        {
          namespace: "temporal",
          name: "pgdata-temporal-postgresql-0",
          phase: "Bound",
        },
      ],
      [
        "pvc-pending",
        {
          namespace: "feeds",
          name: "pgdata-feeds-postgresql-0",
          phase: "Bound",
        },
      ],
      [
        "pvc-deleting",
        {
          namespace: "golink",
          name: "pgdata-golink-postgresql-0",
          phase: "Bound",
        },
      ],
      [
        "pvc-zvol",
        {
          namespace: "media",
          name: "pgdata-media-postgresql-0",
          phase: "Bound",
        },
      ],
      [
        "pvc-missing",
        {
          namespace: "delivery",
          name: "pgdata-delivery-postgresql-0",
          phase: "Bound",
        },
      ],
    ]);

    const live = new Map<string, string>([
      ["zfspv-pool-nvme/pvc-temporal", "128K"],
      ["zfspv-pool-nvme/pvc-grafana-unset", "128K"],
      ["zfspv-pool-nvme/pvc-already-16k", "16K"],
      ["zfspv-pool-nvme/pvc-cr-16k-live-128k", "128K"],
      ["zfspv-pool-nvme/pvc-pending", "128K"],
      ["zfspv-pool-nvme/pvc-deleting", "128K"],
      ["zfspv-pool-nvme/pvc-zvol", "128K"],
    ]);

    const plan = planPostgresRecordsize(volumes, claims, live);

    expect(plan.candidates.map((candidate) => datasetName(candidate))).toEqual([
      "zfspv-pool-nvme/pvc-temporal",
      "zfspv-pool-nvme/pvc-grafana-unset",
      "zfspv-pool-nvme/pvc-cr-16k-live-128k",
    ]);

    expect(
      Object.fromEntries(
        plan.skipped.map(({ volume: skipped, reason }) => [
          skipped.metadata.name,
          reason,
        ]),
      ),
    ).toEqual({
      "pvc-already-16k": `already ${TARGET_RECORDSIZE} in CR and live dataset`,
      "pvc-rehearsal": "rehearsal/recovery namespace pg18-rehearsal-temporal",
      "pvc-recovery": "rehearsal/recovery namespace ops-recovery-experiments",
      "pvc-released": "PV phase Released, not Bound",
      "pvc-pending": "state Pending, not Ready",
      "pvc-deleting": "being deleted",
      "pvc-zvol": "volume type ZVOL",
      "pvc-missing": "dataset not found on the pool",
    });
  });
});

describe("normalizeRecordsize", () => {
  test("treats 16k, 16K, and 16384 as equivalent", () => {
    expect(normalizeRecordsize("16k")).toBe("16k");
    expect(normalizeRecordsize("16K")).toBe("16k");
    expect(normalizeRecordsize("16384")).toBe("16k");
    expect(normalizeRecordsize("128K")).toBe("128k");
    expect(normalizeRecordsize(undefined)).toBeUndefined();
  });
});
