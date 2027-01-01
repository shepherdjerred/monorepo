import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, expect, test } from "vitest";
import { verifyInputs } from "./scout-inputs.ts";
import { reference, verifyCrawl, verifyReports } from "./scout-lake.ts";
import { scoutRecovery } from "./scout-recovery.ts";

const folders: string[] = [];
afterEach(async () => {
  for (const folder of folders.splice(0))
    await rm(folder, { recursive: true, force: true });
});

function sha(data: string) {
  return new Bun.CryptoHasher("sha256").update(data).digest("hex");
}

async function fixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "scout-rehearsal-"));
  folders.push(directory);
  const save = async (file: string, data: unknown) => {
    const json = JSON.stringify(data);
    await Bun.write(path.join(directory, file), json);
    return sha(json);
  };
  const namespace = "scout-beta";
  const backupName = "nightly-backup";
  const at = "2026-01-10T10:00:00.000Z";
  const day = at.slice(0, 10);
  const hash = sha("segment");
  const key = `crawl/v1/route=na1/dt=${day}/seg-${hash}.ndjson.zst`;
  const objects = await Promise.all(
    ["games/g", "leaderboards/l", "prematch/p", key].map(
      async (name, index) => {
        const content = name === key ? "segment" : "payload";
        await Bun.write(path.join(directory, "objects", name), content);
        return {
          key: name,
          versionId: `version-${String(index)}`,
          sha256: sha(content),
        };
      },
    ),
  );
  await save("downloads.json", objects);
  await save("erased.json", {
    namespace,
    capturedAt: at,
    hashes: [sha("erased")],
  });
  const point = {
    namespace,
    backupName,
    asOf: at,
    objects,
    postgresSha256: await save("postgres.json", {
      database: "scout",
      accounts: 1,
      segments: [{ key, day, sha256: hash }],
      erased: [sha("erased")],
    }),
    referenceSha256: await save("reference.json", {}),
  };
  await save("b2.json", point);
  const status = {
    phase: "Completed",
    startTimestamp: at,
    completionTimestamp: at,
  };
  await save("backup.json", {
    metadata: { name: backupName, uid: "backup" },
    status,
  });
  const isolated = "isolated-lake";
  await save("restore.json", {
    metadata: { name: "isolated-pg", uid: "restore" },
    spec: { backupName, namespaceMapping: { [namespace]: isolated } },
    status,
  });
  const bound = { phase: "Bound" };
  await save("postgres-pvc.json", {
    metadata: {
      name: "pgdata-scout-beta-postgresql-0",
      uid: "pg",
      namespace: isolated,
      labels: {
        "velero.io/restore-name": "isolated-pg",
        "velero.io/backup-name": backupName,
      },
    },
    status: bound,
  });
  await save("claim.json", {
    metadata: { name: "scout-storage-claim", uid: "lake", namespace: isolated },
    status: bound,
  });
  await mkdir(path.join(directory, "claim"));
  return { directory, save, point, at, day, hash };
}

test("binds the empty claim to the stage and restored PostgreSQL, then observes CURRENT without legacy SQLite", async () => {
  const { directory, save } = await fixture();
  await expect(scoutRecovery("prod", directory, "start")).rejects.toThrow(
    "do not match",
  );
  const start = await scoutRecovery("beta", directory, "start");
  await save("start.json", start);
  const buildId = `${String(Date.now())}-0001`;
  const build = `claim/report-lake/builds/${buildId}`;
  await Bun.write(path.join(directory, "claim/report-lake/CURRENT"), buildId);
  await save(`${build}/manifest.json`, {
    buildId,
    schemaFingerprint: "tracked",
    crawlSchemaFingerprint: "crawl",
    tier: "rebuild",
    builtAt: new Date().toISOString(),
    matchRows: 2,
    accountRows: 1,
  });
  await save(`${build}/crawl-manifest.json`, {
    crawlSchemaFingerprint: "crawl",
    days: {},
  });
  await expect(
    scoutRecovery("beta", directory, "first"),
  ).resolves.toMatchObject({ accounts: 1, matches: 2 });
  await expect(scoutRecovery("beta", directory, "start")).rejects.toThrow(
    "empty claim",
  );
  await save("claim/backups/db.sqlite-wal", {});
  await expect(scoutRecovery("beta", directory, "first")).rejects.toThrow(
    "Legacy database",
  );
});

test("matches exact B2 versions, bytes and every committed segment", async () => {
  const { directory, point, at, save, hash, day } = await fixture();
  const valid = await verifyInputs(directory, point, at);
  expect(verifyCrawl({ [day]: [hash] }, valid.ledger)).toBe(1);
  expect(() => verifyCrawl({}, valid.ledger)).toThrow("Incomplete");
  expect(() => verifyCrawl({ [day]: [hash, hash] }, valid.ledger)).toThrow(
    "duplicated",
  );
  await save(
    "downloads.json",
    point.objects.map((object) => ({ ...object, versionId: "other" })),
  );
  await expect(verifyInputs(directory, point, at)).rejects.toThrow("version");
  await save("downloads.json", point.objects);
  await Bun.write(path.join(directory, "objects/games/g"), "changed");
  await expect(verifyInputs(directory, point, at)).rejects.toThrow("content");
});

test("requires current erasures and a matched recovery-point database", async () => {
  const { directory, point, at, save } = await fixture();
  await save("erased.json", {
    namespace: point.namespace,
    capturedAt: at,
    hashes: [sha("later")],
  });
  await expect(verifyInputs(directory, point, at)).rejects.toThrow("erasure");
  await save("postgres.json", {});
  await expect(verifyInputs(directory, point, at)).rejects.toThrow(
    "PostgreSQL export",
  );
});

test("checks all 42 retained days and rejects wrong-day coverage, report drift and erased crawl rows", () => {
  const ledger = new Map(
    Array.from({ length: 42 }, (_, day) => [
      sha(String(day)),
      new Date(Date.UTC(2026, 0, day + 1)).toISOString().slice(0, 10),
    ]),
  );
  const days = Object.fromEntries(
    [...ledger].map(([hash, day]) => [day, [hash]]),
  );
  expect(verifyCrawl(days, ledger)).toBe(42);
  expect(() =>
    verifyCrawl({ ...days, "2026-01-01": [sha("3")] }, ledger),
  ).toThrow("Unexpected");
  const expected = reference.parse({
    namespace: "scout-prod",
    schemaFingerprint: "tracked",
    crawlSchemaFingerprint: "crawl",
    tables: ["matches", "prematch", "accounts", "matches_crawl"].map(
      (name) => ({
        name,
        checksum: "1",
        total: 1,
        erased: 0,
      }),
    ),
  });
  verifyReports(expected, expected, 1);
  expect(() => verifyReports(expected, expected, 2)).toThrow("Account count");
  const changed = expected.tables.map((item) => ({ ...item, checksum: "2" }));
  expect(() =>
    verifyReports(expected, { ...expected, tables: changed }, 1),
  ).toThrow("content");
  expect(() =>
    reference.parse({
      ...expected,
      tables: changed.map((item) => ({ ...item, erased: 1 })),
    }),
  ).toThrow();
});
