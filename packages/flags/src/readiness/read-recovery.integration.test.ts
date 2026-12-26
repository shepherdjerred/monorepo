import { Client } from "pg";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { createFlagsEvaluationApp } from "@shepherdjerred/flags/app.ts";
import { createFlagsApp } from "@shepherdjerred/flags/app.test-support.ts";
import { createMigratedTestDatabase } from "@shepherdjerred/flags/postgres-test-database.ts";
import { PostgresFlagsStore } from "@shepherdjerred/flags/postgres-store.ts";
import { startServer } from "@shepherdjerred/flags/server.ts";
import { databaseLink } from "./database-link.test-support.ts";
import {
  createFlagsPool,
  FLAGS_SERVING_LIMITS,
  flagsPoolConfig,
} from "./postgres-pool.ts";
import {
  createIdleConnectionReset,
  createReadRecovery,
  FLAGS_READ_LIMITS,
} from "./read-recovery.ts";

const actor = { kind: "system", id: "seed" } as const;
/** The TypeScript flag client's own request timeout. */
const CONSUMER_TIMEOUT_MS = 10_000;
const MAX_CONNECTIONS = flagsPoolConfig("").max;

beforeEach(() => {
  vi.spyOn(console, "warn").mockReturnValue();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function loggedResets(): string[] {
  return vi
    .mocked(console.warn)
    .mock.calls.map(([line]) => String(line))
    .filter((line) => line.includes("flags_database_idle_connections_reset"));
}

test.each([
  {
    title: "reads after a silent drop are answered",
    reads: 10,
    // No read had to wait for a dead connection to time out.
    withinMs: FLAGS_SERVING_LIMITS.query_timeout,
    resets: [1],
  },
  {
    title: "so are more reads than connections",
    reads: 40,
    withinMs: CONSUMER_TIMEOUT_MS,
    // They hold every dead connection themselves, unless the first read gives
    // up before the last one has started.
    resets: [0, 1],
  },
])("$title", async ({ reads, withinMs, resets }) => {
  const database = await createMigratedTestDatabase();
  const link = await databaseLink(database.databaseUrl);
  vi.stubEnv("FLAGS_DATABASE_URL", link.url);
  vi.stubEnv("FLAGS_EVALUATION_PORT", "0");
  vi.stubEnv("FLAGS_TRUSTED_PROXIES", "127.0.0.1");
  const started = await startServer(0, "127.0.0.1", { handleSignals: false });
  const snapshots = (count: number) =>
    Promise.all(
      Array.from({ length: count }, async () => {
        const response = await fetch(
          `http://127.0.0.1:${String(started.evaluationPort)}/v1/deployments/scout/prod/snapshot`,
        );
        await response.arrayBuffer();
        return response.status;
      }),
    );
  const scrape = async () => {
    const response = await fetch(
      `http://127.0.0.1:${String(started.port)}/metrics`,
    );
    return response.text();
  };
  try {
    // Fill the pool, so that every one of its connections is dropped. Scrapes
    // read the database outside the recovery, so a slow one cannot pause it.
    await Promise.all(
      Array.from({ length: 2 * MAX_CONNECTIONS }, () => scrape()),
    );
    const openedBefore = link.opened();
    expect(openedBefore).toBeGreaterThanOrEqual(MAX_CONNECTIONS);
    link.drop();
    const startedAt = performance.now();
    expect(await snapshots(reads)).toEqual(
      Array.from({ length: reads }, () => 200),
    );
    expect(performance.now() - startedAt).toBeLessThan(withinMs);
    const resetCount = loggedResets().length;
    expect(resets).toContain(resetCount);
    expect(link.opened() - openedBefore).toBeLessThanOrEqual(
      Math.min(reads, MAX_CONNECTIONS),
    );
    expect(await snapshots(1)).toEqual([200]);
    const exposed = await scrape();
    expect(exposed).toMatch(
      new RegExp(
        String.raw`flags_database_idle_connection_resets_total\{.*\} ${String(resetCount)}\n`,
        "u",
      ),
    );
    expect(exposed).toMatch(
      /flags_database_read_retries_total\{.*outcome="answered".*\} [1-9]/u,
    );
  } finally {
    await started.stop();
    await link.close();
    await database.drop();
  }
});

test("while PostgreSQL does not answer at all, a read fails within its limits", async () => {
  const database = await createMigratedTestDatabase();
  const link = await databaseLink(database.databaseUrl);
  const store = await PostgresFlagsStore.open(link.url);
  try {
    link.stall();
    const startedAt = performance.now();
    await expect(
      store.recovery.run(() => store.revision("scout/prod")),
    ).rejects.toThrow("PostgreSQL did not answer a read");
    expect(performance.now() - startedAt).toBeLessThan(
      FLAGS_READ_LIMITS.totalMs + 1000,
    );
  } finally {
    // The store waits for its connections, so they have to go first.
    link.cut();
    await store.close();
    await link.close();
    await database.drop();
  }
});

test("a write whose connection was dropped fails and is not repeated", async () => {
  const database = await createMigratedTestDatabase();
  const link = await databaseLink(database.databaseUrl);
  const store = await PostgresFlagsStore.open(link.url);
  try {
    await store.seedFromInventory(actor);
    // One connection is idle, so a second attempt would open a new one and
    // succeed.
    link.drop();
    const openedBefore = link.opened();
    await expect(store.apply("scout/prod", 1, [], actor)).rejects.toThrow();
    expect(link.opened()).toBe(openedBefore);
    expect(await store.recovery.run(() => store.revision("scout/prod"))).toBe(
      1,
    );
  } finally {
    await store.close();
    await link.close();
    await database.drop();
  }
});

/** The SQL each `pg` query call was given, in order. */
function recordStatements(): () => string[] {
  const query = vi.spyOn(Client.prototype, "query");
  return () =>
    query.mock.calls.map((call: readonly unknown[]) => {
      const [statement] = call;
      if (typeof statement === "string") return statement;
      return typeof statement === "object" &&
        statement !== null &&
        "text" in statement
        ? String(statement.text)
        : "unknown";
    });
}

/** A management write, as the reconcile tooling sends it. */
const post = (path: string, body: unknown) => ({
  path,
  init: {
    method: "POST",
    headers: {
      authorization: "Bearer machine-secret",
      "content-type": "application/json",
    },
    body: JSON.stringify(body),
  },
});

test("only plain reads can run twice: no write and nothing in a transaction", async () => {
  const database = await createMigratedTestDatabase();
  const store = await PostgresFlagsStore.open(database.databaseUrl);
  try {
    await store.seedFromInventory(actor);
    const recovering = vi.spyOn(store.recovery, "run");
    const evaluation = createFlagsEvaluationApp({ store });
    const management = createFlagsApp({
      store,
      auth: {
        machineToken: "machine-secret",
        operatorLogins: [],
        trustedProxyAddresses: [],
        publicOrigin: "https://flags.example.test",
      },
    });

    const reads = recordStatements();
    const snapshot = await evaluation.request(
      "/v1/deployments/scout/prod/snapshot",
    );
    expect(snapshot.status).toBe(200);
    const evaluated = await evaluation.request("/v1/evaluate", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ deployment: "scout/prod", key: "missing" }),
    });
    expect(evaluated.status).toBe(404);
    expect(recovering).toHaveBeenCalledTimes(2);
    const readStatements = reads();
    expect(readStatements.length).toBeGreaterThan(2);
    // Neither BEGIN nor a locking or writing statement.
    for (const statement of readStatements) {
      expect(statement).toMatch(/^\s*SELECT\b/iu);
      expect(statement).not.toMatch(/\bFOR (?:NO KEY )?(?:UPDATE|SHARE)\b/iu);
    }

    recovering.mockClear();
    const flag = {
      type: "boolean",
      key: "delivery-writes-enabled",
      default: false,
      rollouts: [],
    };
    for (const { path, init } of [
      post("/v1/deployments/scout/prod/create-missing", { flags: [flag] }),
      post("/v1/deployments/scout/prod/apply", {
        expectedRevision: 2,
        flags: [{ ...flag, default: true }],
      }),
      post("/v1/deployments/scout/prod/retire", {
        expectedRevision: 3,
        keys: ["delivery-writes-enabled"],
      }),
      post("/trpc/deployments.applyFlags", {
        deployment: "scout/prod",
        expectedRevision: 4,
        flags: [flag],
      }),
    ]) {
      const response = await management.request(path, init);
      expect(response.status, await response.text()).toBe(200);
    }
    const all = reads();
    expect(all.slice(readStatements.length)).toContain("BEGIN");
    expect(recovering).not.toHaveBeenCalled();
  } finally {
    await store.close();
    await database.drop();
  }
});

test("reads that fail together leave a transaction in progress alone", async () => {
  const database = await createMigratedTestDatabase();
  const pool = createFlagsPool(database.databaseUrl);
  const { run } = createReadRecovery(pool);
  try {
    await pool.query("CREATE TABLE written (id int)");
    const writer = await pool.connect();
    await writer.query("BEGIN");
    await writer.query("INSERT INTO written VALUES (1)");
    const idle = await Promise.all(
      Array.from({ length: 5 }, () => pool.connect()),
    );
    for (const client of idle) client.release();
    expect(pool.idleCount).toBe(5);

    await Promise.all(
      Array.from({ length: 20 }, () => {
        let attempts = 0;
        return run(async () => {
          attempts += 1;
          if (attempts === 1) throw new Error("Query read timeout");
          await pool.query("SELECT 1");
        });
      }),
    );
    expect(loggedResets()).toEqual([expect.stringContaining('"closed":5')]);

    await writer.query("COMMIT");
    writer.release();
    const { rows } = await pool.query("SELECT id FROM written");
    expect(rows).toEqual([{ id: 1 }]);
  } finally {
    await pool.end();
    await database.drop();
  }
});

test("a reset keeps the idle connections that answered since", async () => {
  const database = await createMigratedTestDatabase();
  const pool = createFlagsPool(database.databaseUrl);
  const reset = createIdleConnectionReset(pool);
  try {
    const [older, newer] = await Promise.all([pool.connect(), pool.connect()]);
    older.release();
    await new Promise((resolve) => setTimeout(resolve, 20));
    const since = performance.now();
    newer.release();
    await reset(since);
    expect(pool.totalCount).toBe(1);
    const kept = await pool.connect();
    expect(kept).toBe(newer);
    kept.release();
  } finally {
    await pool.end();
    await database.drop();
  }
});

test("a slow database keeps its connections and gets each later read once", async () => {
  const database = await createMigratedTestDatabase();
  const pool = createFlagsPool(database.databaseUrl);
  const { run } = createReadRecovery(pool);
  let queries = 0;
  /** Five reads at once, each slower than `firstAttemptMs`. */
  const slowReads = () =>
    Promise.all(
      Array.from({ length: 5 }, () =>
        run(async () => {
          queries += 1;
          await pool.query("SELECT pg_sleep(1.5)");
        }),
      ),
    );
  try {
    await slowReads();
    expect(queries).toBe(10);
    // The repeats finish too: nothing cancels them.
    await vi.waitFor(
      () => {
        expect(pool.idleCount).toBe(pool.totalCount);
      },
      { timeout: 5000 },
    );
    const connections = pool.totalCount;
    await slowReads();
    await slowReads();
    expect(queries).toBe(20);
    expect(pool.totalCount).toBe(connections);
    expect(loggedResets().length).toBeLessThanOrEqual(1);
  } finally {
    await pool.end();
    await database.drop();
  }
});
