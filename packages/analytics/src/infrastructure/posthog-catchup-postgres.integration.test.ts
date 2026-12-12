import { createHash, randomUUID } from "node:crypto";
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
import { runPosthogCatchupPreflight } from "./posthog-catchup-cli.ts";
import type { ResolvedSitesCatalog } from "#domain/sites-config.ts";

let pool: Pool;
let database: OwnedTestDatabaseHandle | undefined;
const range = { start: "2026-12-06T00:00:00Z", end: "2026-12-07T00:00:00Z" };
const timestamp = "2026-12-06T13:30:10.123456Z";
const distinctId = `fixture-${randomUUID()}`;

beforeAll(async () => {
  const shared = ensureSharedPostgres();
  database = await createEmptyTestDatabase({
    prefix: "tracker",
    kind: "test",
    adminUrl: shared.superUrl,
  });
  const migrate = await runCommandAsync(["bun", "run", "migrate:deploy"], {
    cwd: path.resolve(import.meta.dir, "../.."),
    env: envWithPostgresBin({ DATABASE_URL: database.url }),
  });
  if (migrate.exitCode !== 0)
    throw new Error("analytics test database migration failed");
  pool = new Pool({ connectionString: database.url });
});
afterAll(async () => {
  if (pool !== undefined) await pool.end();
  if (database !== undefined) await database.drop();
});

describe("event-only PostgreSQL catch-up", () => {
  test("completed export preflight includes late events without writing", async () => {
    const eventUuid = randomUUID();
    const runId = randomUUID();
    const partId = randomUUID();
    const insertId = `preflight-${randomUUID()}`;
    const bytes = `${JSON.stringify({
      uuid: eventUuid,
      event: "preflight",
      distinct_id: distinctId,
      timestamp: "2026-11-01T01:02:03.123456Z",
      _inserted_at: timestamp,
      properties: {
        site_key: "catchup-test",
        source: "backend",
        $insert_id: insertId,
      },
    })}\n`;
    let calls = 0;
    const fetchFn = () => {
      calls += 1;
      if (calls === 1)
        return Promise.resolve(
          Response.json({
            status: "Completed",
            files: [partId],
            records_completed: 1,
          }),
        );
      if (calls === 2)
        return Promise.resolve(
          new Response(null, {
            status: 302,
            headers: { location: "https://bucket.s3.amazonaws.com/fixture" },
          }),
        );
      if (calls === 3) return Promise.resolve(new Response(bytes));
      if (calls === 4)
        return Promise.resolve(
          Response.json({
            columns: [
              "id",
              "batch_export_on_demand_id",
              "data_interval_start",
              "data_interval_end",
              "status",
              "records_completed",
            ],
            results: [
              [
                runId,
                "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
                range.start,
                range.end,
                "Completed",
                1,
              ],
            ],
          }),
        );
      if (calls === 5)
        return Promise.resolve(
          Response.json({
            columns: ["id", "model", "filters", "deleted", "source_id"],
            results: [
              ["bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb", "events", null, 0, null],
            ],
          }),
        );
      throw new Error("unexpected request");
    };
    const catalog: ResolvedSitesCatalog = {
      sites: [],
      allowedHosts: new Set(),
      allowedOrigins: new Set(),
      hostToSiteKey: new Map(),
      siteKeyToHostname: new Map([["catchup-test", "fixture.test"]]),
      projectToken: null,
    };
    expect(
      await runPosthogCatchupPreflight({
        runId,
        range,
        projectId: 1,
        apiKey: "fixture",
        pool,
        catalog,
        fetchFn,
      }),
    ).toEqual({
      executionId: expect.any(String),
      startedAt: expect.any(String),
      runId,
      projectId: 1,
      range,
      snapshotId: `${runId}:${createHash("sha256").update(partId).update("\0").update(bytes).digest("hex")}`,
      exportRecords: 1,
      exact: 0,
      missing: 1,
      conflict: 0,
      ambiguous: 0,
      scopeVerified: true,
      sourceCompletenessVerified: false,
    });
    const stored = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM events WHERE insert_id = $1",
      [insertId],
    );
    expect(stored.rows[0]?.count).toBe("0");
  });
});
