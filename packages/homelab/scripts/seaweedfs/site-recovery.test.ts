import { describe, expect, test } from "vitest";
import {
  recoveryInventory,
  recoveryInputs,
  RecordsSchema,
} from "./site-recovery.ts";

const environment = "scout-for-lol/prod";
const owners = { "scout-frontend": environment };
const rollbacks = new Map([[environment, ["previous"]]]);
const current = {
  key: `sites/scout-frontend/${"a".repeat(64)}.tar.zst`,
  size: 100,
};
const previous = {
  key: `sites/scout-frontend/${"b".repeat(64)}.tar`,
  size: 200,
};
const artifact = {
  key: current.key,
  component: "archive:scout-frontend",
  digest: `sha256:${"a".repeat(64)}`,
  backendDigest: `sha256:${"c".repeat(64)}`,
  sourceRevision: "d".repeat(40),
  siteArchive: true,
  version: "build-2",
  revisions: ["accepted", "observed"],
};
const records = RecordsSchema.parse({
  artifacts: [
    artifact,
    {
      ...artifact,
      key: previous.key,
      version: "build-1",
      digest: `sha256:${"b".repeat(64)}`,
      revisions: ["previous"],
    },
  ],
  selections: [{ environment, accepted: "accepted", required: ["observed"] }],
});

describe("Delivery site recovery evidence", () => {
  test("keeps each producer of a shared archive and separates unregistered uploads", () => {
    const upload = {
      key: `sites/scout-frontend/${"e".repeat(64)}.tar`,
      size: 42,
    };
    const repeated = {
      ...artifact,
      siteArchive: true as const,
      revisions: [],
      sourceRevision: "e".repeat(40),
    };
    const result = recoveryInventory(
      [current, previous, upload],
      { ...records, artifacts: [...records.artifacts, repeated] },
      owners,
      rollbacks,
    );
    expect(result.requiredSets).toBe(3);
    expect(result.covered).toHaveLength(2);
    expect(result.covered[0]?.sources).toMatchObject([
      { sourceRevision: artifact.sourceRevision, acceptedBy: [environment] },
      { sourceRevision: repeated.sourceRevision, acceptedBy: [] },
    ]);
    expect(result.unregistered).toEqual([upload]);
  });

  test("refuses missing local selections, eligible rollbacks and unknown producers", () => {
    for (const objects of [
      [current],
      [previous],
      [current, previous, previous],
      [current, previous, { key: "sites/unowned/source.tar", size: 1 }],
    ]) {
      expect(() =>
        recoveryInventory(objects, records, owners, rollbacks),
      ).toThrow();
    }
    expect(() =>
      recoveryInventory([current, previous], records, owners, new Map()),
    ).toThrow(/rollback/u);
    expect(() =>
      recoveryInventory(
        [current, previous],
        records,
        { ...owners, cook: "cook/prod" },
        rollbacks,
      ),
    ).toThrow(/Missing selection/u);
  });

  test("rejects inconsistent digest, missing Scout backend or invalid build provenance", () => {
    for (const change of [
      { digest: `sha256:${"f".repeat(64)}` },
      { backendDigest: null },
      { component: "archive:webring" },
    ]) {
      expect(() =>
        recoveryInventory(
          [current, previous],
          {
            ...records,
            artifacts: records.artifacts.map((row) => ({ ...row, ...change })),
          },
          owners,
          rollbacks,
        ),
      ).toThrow(/Inconsistent Delivery/u);
    }
    for (const change of [{ sourceRevision: "main" }, { siteArchive: false }]) {
      expect(() =>
        RecordsSchema.parse({
          ...records,
          artifacts: [{ ...artifact, ...change }],
        }),
      ).toThrow();
    }
    expect(recoveryInputs("scout-frontend")).toContain(
      "config/analytics-sites.json",
    );
    expect(recoveryInputs("sjer-red")).toContain(
      "packages/sjer.red/package.json",
    );
  });
});
