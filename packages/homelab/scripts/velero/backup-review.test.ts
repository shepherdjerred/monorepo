import { expect, test } from "vitest";
import { coverage } from "./backup-coverage.ts";
import {
  ambiguousKeys,
  isStream,
  reviewSite,
  reviewZfs,
  type Roots,
  type Version,
} from "./backup-review.ts";

const volume = "pvc-00000000-0000-0000-0000-000000000001";
test("uses the actual run policy and separates missing catalogs from held streams", () => {
  const backup = "monthly-backup-v2-20260901000000";
  const run = {
    metadata: { name: backup },
    status: { phase: "Completed", startTimestamp: "2026-09-01T00:00:00Z" },
    spec: {
      storageLocation: "age",
      includedNamespaces: ["*"],
      labelSelector: { matchLabels: { "velero.io/backup": "enabled" } },
    },
  };
  const claim = {
    metadata: {
      namespace: "temporal",
      name: "pgdata-temporal-postgresql-0",
      creationTimestamp: "2026-08-01T00:00:00Z",
      labels: {
        "velero.io/backup": "enabled",
        "velero.io/exclude-from-backup": "false",
        application: "spilo",
        "cluster-name": "temporal-postgresql",
        team: "homelab",
      },
    },
    spec: { volumeName: volume },
  };
  const report = {
    format: 1 as const,
    through: "2026-09-02T00:00:00Z",
    records: [
      {
        Key: "zfspv-age/backups/test",
        bucket: "sjerred-velero",
        volume,
        backup,
        IsLatest: true,
        reason: "hold-unresolved-chain",
      },
    ],
  };
  const next = {
    ...run,
    metadata: { name: "monthly-backup-v2-20260901010000" },
    spec: {
      ...run.spec,
      resourcePolicy: { name: "velero-monthly-volume-policy" },
    },
  };
  const result = coverage(report, [claim], [run, next]);
  expect(result).toMatchObject({ runs: 2, found: 1, expected: 1, missing: [] });
  expect(result.missingCatalog).toHaveLength(2);
  expect(result.held).toHaveLength(1);
  expect(
    coverage({ ...report, records: [] }, [claim], [run]).missing,
  ).toHaveLength(1);
  expect(() =>
    coverage(
      report,
      [claim],
      [{ ...run, spec: { ...run.spec, labelSelector: {} } }],
    ),
  ).toThrow();
});
test("quarantines contradictory markers, missing heads and duplicate latest rows", () => {
  expect(isStream("zfspv-age/expiry/v1/test.age")).toBe(false);
  const key = "sites/example/" + "1".repeat(64) + ".tar";
  const file = version("crypt/delivery-artifacts/" + key + ".bin");
  const ambiguous = ambiguousKeys([
    file,
    { Key: file.Key, IsLatest: true },
    { Key: "missing", IsLatest: false },
    { Key: "good", IsLatest: true },
  ]);
  expect(ambiguous).toEqual(new Set([file.Key, "missing"]));
  expect(
    reviewSite(file, new Map([[key, ["a".repeat(40)]]]), ambiguous).reason,
  ).toBe("hold-ambiguous-version");
});
const roots: Roots = {
  backups: new Set(),
  snapshots: new Set(),
  busy: false,
  volumes: new Map([[volume, "example/claim"]]),
};
function version(key: string): Version {
  return {
    Key: key,
    VersionId: "test-id",
    IsLatest: true,
    ETag: "etag",
    Size: 7,
    LastModified: "2026-08-10T00:00:00Z",
  };
}
function stream(cadence: string, toGuid: string, fromGuid = "0") {
  const schedule = cadence + "-backup-v2";
  const backup = schedule + "-2026081000000" + toGuid;
  const key =
    "zfspv-age/backups/" +
    backup +
    "/torvalds/zfs/-" +
    schedule +
    "-" +
    volume +
    "-" +
    backup;
  return {
    key,
    backup,
    files: ["", ".chain.json", ".zfsvol"].map((suffix) =>
      version(key + suffix),
    ),
    chain: {
      version: 1,
      key,
      backup,
      volume,
      bytes: 7,
      fromGuid,
      toGuid,
      schedule,
    },
  };
}

test("includes retained catalog ancestors across schedules, plus ZFSBackup roots", () => {
  const base = stream("weekly", "1");
  const child = stream("daily", "2", "1");
  const local = stream("daily", "3");
  const stale = stream("daily", "4");
  const streams = [base, child, local, stale];
  const chains = new Map<string, unknown>(streams.map((s) => [s.key, s.chain]));
  chains.set(child.key, {
    ...child.chain,
    version: 2,
    encryption: "age",
    integrity: "age-v1",
    parentKey: base.key,
  });
  const catalog = version(
    "torvalds/age/backups/backups/" + child.backup + "/velero-backup.json",
  );
  const rows = reviewZfs(
    [...streams.flatMap((s) => s.files), catalog],
    chains,
    { ...roots, snapshots: new Set([volume + "/" + local.backup]) },
  );
  expect(
    rows.filter((r) => r.reason === "required-ancestor").map((r) => r.Key),
  ).toEqual(base.files.map((r) => r.Key));
  expect(rows.filter((r) => r.reason === "retained-root")).toHaveLength(6);
  expect(
    rows.filter((r) => r.reason === "review-unreferenced").map((r) => r.Key),
  ).toEqual(stale.files.map((r) => r.Key));
});

test("holds entire family for missing, ambiguous, cyclic or inconsistent dependencies", () => {
  const a = stream("daily", "1");
  const b = stream("daily", "2", "1");
  for (const metadata of [
    undefined,
    { ...a.chain, bytes: 4 },
    { ...a.chain, toGuid: "2" },
    { ...a.chain, fromGuid: "2" },
    { ...a.chain, fromGuid: "9" },
    { ...a.chain, key: "another-key" },
    { ...a.chain, version: 3 },
  ]) {
    const result = reviewZfs(
      [...a.files, ...b.files],
      new Map<string, unknown>([
        [a.key, metadata],
        [b.key, b.chain],
      ]),
      roots,
    );
    expect(result.every((r) => r.reason === "hold-unresolved-chain")).toBe(
      true,
    );
  }
});

test("keeps missing siblings, unmapped PVs, active operations and hidden versions out of review", () => {
  const a = stream("weekly", "1");
  const chains = new Map([[a.key, a.chain]]);
  for (const [files, current] of [
    [a.files.slice(0, 2), roots],
    [a.files, { ...roots, volumes: new Map<string, string>() }],
    [a.files, { ...roots, busy: true }],
    [a.files.map((f) => ({ ...f, IsLatest: false })), roots],
  ] as const) {
    expect(
      reviewZfs(files, chains, current).some((r) =>
        r.reason.startsWith("review-"),
      ),
    ).toBe(false);
  }
});

test("requires a current exact site path with registered source evidence", () => {
  const key = "sites/example/" + "1".repeat(64) + ".tar.zst";
  const current = version("crypt/delivery-artifacts/" + key + ".bin");
  const sources = new Map([[key, ["a".repeat(40)]]]);
  expect(reviewSite(current, sources).reason).toBe("review-rebuildable-site");
  expect(reviewSite(current, new Map()).reason).toBe(
    "hold-no-source-or-staging",
  );
  expect(reviewSite({ ...current, IsLatest: false }, sources).reason).toBe(
    "await-lifecycle",
  );
  for (const path of [
    current.Key.replace("/sites/", "/sites-old/"),
    current.Key + ".tmp",
    "crypt/scout-prod/games/1",
  ]) {
    expect(reviewSite(version(path), sources).reason).toBe(
      "hold-no-source-or-staging",
    );
  }
});
