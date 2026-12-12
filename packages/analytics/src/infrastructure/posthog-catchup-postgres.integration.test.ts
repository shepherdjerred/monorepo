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
      return Promise.resolve(new Response(bytes));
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
      scopeVerified: false,
    });
    const stored = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM events WHERE insert_id = $1",
      [insertId],
    );
    expect(stored.rows[0]?.count).toBe("0");
  });
});
