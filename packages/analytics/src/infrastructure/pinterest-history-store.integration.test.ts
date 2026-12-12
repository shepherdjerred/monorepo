import path from "node:path";
import {
  createEmptyTestDatabase,
  ensureSharedPostgres,
  envWithPostgresBin,
  runCommandAsync,
  type OwnedTestDatabaseHandle,
} from "@shepherdjerred/test-postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import {
  createPinterestCampaignSnapshot,
  createPinterestHistorySnapshot,
} from "#domain/pinterest-history-snapshot.ts";
import { archivePinterestHistory } from "./pinterest-history-store.ts";

let db: OwnedTestDatabaseHandle | undefined;
let pool: Pool;
const options = {
  start: "2026-05-01",
  end: "2026-06-01",
  snapshot: createPinterestHistorySnapshot({
    columns: ["date", "campaign_id", "impression_1", "impression_2"],
    columnTypes: [
      "Nullable(String)",
      "Nullable(String)",
      "Nullable(Int64)",
      "Nullable(Int64)",
    ],
    rows: [["2026-05-13", "123", "9007199254740993", null]],
    expectedCount: 1,
  }),
  campaigns: createPinterestCampaignSnapshot({
    columns: ["id", "name", "status"],
    columnTypes: ["Nullable(String)", "Nullable(String)", "Nullable(String)"],
    rows: [["123", "Example", null]],
    expectedCount: 1,
  }),
};

beforeAll(async () => {
  const shared = ensureSharedPostgres();
  db = await createEmptyTestDatabase({
    prefix: "tracker",
    kind: "test",
    adminUrl: shared.superUrl,
  });
  const migration = await runCommandAsync(["bun", "run", "migrate:deploy"], {
    cwd: path.resolve(import.meta.dir, "../.."),
    env: envWithPostgresBin({ DATABASE_URL: db.url }),
  });
  if (migration.exitCode !== 0)
    throw new Error("analytics test database migration failed");
  pool = new Pool({ connectionString: db.url });
});

afterAll(async () => {
  await pool?.end();
  await db?.drop();
});

describe("Pinterest history archive", () => {
  test("publishes exact source values once without changing live metrics", async () => {
    const first = await archivePinterestHistory({ pool, ...options });
    const second = await archivePinterestHistory({ pool, ...options });
    expect(first.created).toBe(true);
    expect(second).toEqual({ id: first.id, created: false });
    const rows = await pool.query<{ values: unknown }>(
      `SELECT "values" FROM pinterest_history_rows WHERE snapshot_id = $1`,
      [first.id],
    );
    expect(rows.rows).toEqual([
      { values: ["2026-05-13", "123", "9007199254740993", null] },
    ]);
    const live = await pool.query<{ count: string }>(
      "SELECT count(*) FROM pinterest_daily_metrics",
    );
    expect(live.rows[0]?.count).toBe("0");
  });

  test("rejects a corrupt snapshot without publishing a manifest", async () => {
    const before = await pool.query<{ count: string }>(
      "SELECT count(*) FROM pinterest_history_snapshots",
    );
    await expect(
      archivePinterestHistory({
        pool,
        ...options,
        snapshot: { ...options.snapshot, contentSha256: "a".repeat(64) },
      }),
    ).rejects.toThrow("digest mismatch");
    const after = await pool.query<{ count: string }>(
      "SELECT count(*) FROM pinterest_history_snapshots",
    );
    expect(after.rows).toEqual(before.rows);
  });

  test("concurrent identical requests publish exactly one archive", async () => {
    const unique = { ...options, start: "2026-05-02" };
    const [first, second] = await Promise.all([
      archivePinterestHistory({ pool, ...unique }),
      archivePinterestHistory({ pool, ...unique }),
    ]);
    expect(first.id).toBe(second.id);
    expect(
      [first.created, second.created].sort((a, b) => Number(a) - Number(b)),
    ).toEqual([false, true]);
    const count = await pool.query<{ count: string }>(
      "SELECT count(*) FROM pinterest_history_snapshots WHERE id = $1",
      [first.id],
    );
    expect(count.rows[0]?.count).toBe("1");
  });

  test("rolls back manifest and metric rows when campaign insertion fails", async () => {
    const before = await pool.query<{ count: string }>(
      "SELECT count(*) FROM pinterest_history_snapshots",
    );
    await pool.query(
      `CREATE FUNCTION test_reject_campaign() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'test failure'; END $$`,
    );
    await pool.query(
      `CREATE TRIGGER test_reject_campaign BEFORE INSERT ON pinterest_history_campaigns FOR EACH ROW EXECUTE FUNCTION test_reject_campaign()`,
    );
    try {
      await expect(
        archivePinterestHistory({ pool, ...options, start: "2026-05-03" }),
      ).rejects.toThrow();
      const after = await pool.query<{ count: string }>(
        "SELECT count(*) FROM pinterest_history_snapshots",
      );
      expect(after.rows).toEqual(before.rows);
      const orphanRows = await pool.query<{ count: string }>(
        `SELECT count(*) FROM pinterest_history_rows r LEFT JOIN pinterest_history_snapshots s ON r.snapshot_id = s.id WHERE s.id IS NULL`,
      );
      expect(orphanRows.rows[0]?.count).toBe("0");
    } finally {
      await pool.query(
        "DROP TRIGGER test_reject_campaign ON pinterest_history_campaigns",
      );
      await pool.query("DROP FUNCTION test_reject_campaign()");
    }
  });
});
