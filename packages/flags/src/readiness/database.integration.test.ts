import { connect, createServer, type Socket } from "node:net";
import { expect, test, vi } from "vitest";
import {
  createFlagsPool,
  createFlagsPrismaClient,
  FLAGS_SERVING_LIMITS,
} from "./postgres-pool.ts";
import { createMigratedTestDatabase } from "@shepherdjerred/flags/postgres-test-database.ts";
import { PostgresFlagsStore } from "@shepherdjerred/flags/postgres-store.ts";
import { startServer } from "@shepherdjerred/flags/server.ts";

/**
 * A TCP proxy in front of PostgreSQL whose link a test can stall (open
 * sockets that never answer, as in a network partition) or cut.
 */
async function databaseLink(databaseUrl: string) {
  const target = new URL(databaseUrl);
  let mode: "up" | "stalled" | "down" = "up";
  const sockets = new Set<Socket>();
  const server = createServer((client) => {
    if (mode === "down") {
      client.destroy();
      return;
    }
    const upstream = connect(Number(target.port), target.hostname);
    for (const [from, to] of [
      [client, upstream],
      [upstream, client],
    ] as const) {
      sockets.add(from);
      // A socket opened or used during a stall stays dead afterwards.
      let dead = false;
      from.on("data", (chunk) => {
        dead ||= mode === "stalled";
        if (!dead) to.write(chunk);
      });
      from.on("error", () => to.destroy());
      from.on("close", () => {
        sockets.delete(from);
        to.destroy();
      });
    }
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("the database link did not bind a TCP port");
  }
  const url = new URL(databaseUrl);
  url.hostname = "127.0.0.1";
  url.port = String(address.port);
  const cut = () => {
    for (const socket of sockets) socket.destroy();
  };
  return {
    url: url.toString(),
    up: () => {
      mode = "up";
    },
    stall: () => {
      mode = "stalled";
    },
    cut: () => {
      mode = "down";
      cut();
    },
    close: async () => {
      cut();
      await new Promise((resolve) => server.close(resolve));
    },
  };
}

/** The TypeScript flag client's own request timeout. */
const CONSUMER_TIMEOUT_MS = 10_000;

test("a server leaves readiness, not liveness, while PostgreSQL is stalled or down", async () => {
  const database = await createMigratedTestDatabase();
  const link = await databaseLink(database.databaseUrl);
  const observer = createFlagsPrismaClient(database.databaseUrl);
  vi.stubEnv("FLAGS_DATABASE_URL", link.url);
  vi.stubEnv("FLAGS_EVALUATION_PORT", "0");
  vi.stubEnv("FLAGS_TRUSTED_PROXIES", "127.0.0.1");
  const started = await startServer(0, "127.0.0.1", { handleSignals: false });
  const listeners = [started.evaluationPort, started.port].map(
    (port) => `http://127.0.0.1:${String(port)}`,
  );
  const probe = async (path: string) =>
    Promise.all(
      listeners.map(async (base) => {
        const startedAt = performance.now();
        const { status } = await fetch(`${base}${path}`);
        // The kubelet gives up on a probe after 1 s.
        expect(performance.now() - startedAt).toBeLessThan(1000);
        return status;
      }),
    );
  const probeConnections = async () => {
    const rows = await observer.$queryRaw<{ readonly count: number }[]>`
      SELECT count(*)::int AS count FROM pg_stat_activity
      WHERE application_name = 'flags-readiness' AND datname = current_database()`;
    return rows[0]?.count;
  };
  const recovers = async () =>
    vi.waitFor(
      async () => {
        expect(await probe("/readyz")).toEqual([200, 200]);
      },
      { timeout: 10_000, interval: 100 },
    );
  /** What a consumer reads, through the pool that serves evaluations. */
  const snapshot = async () => {
    const response = await fetch(
      `${String(listeners[0])}/v1/deployments/scout/prod/snapshot`,
      { signal: AbortSignal.timeout(CONSUMER_TIMEOUT_MS) },
    );
    await response.arrayBuffer();
    return response.status;
  };
  // More at once than the serving pool has connections.
  const snapshots = async () =>
    Promise.allSettled(Array.from({ length: 40 }, snapshot));
  try {
    await recovers();
    // Open the pool's connections, so the stall kills ones that worked.
    await snapshots();
    await Promise.all(Array.from({ length: 20 }, () => probe("/readyz")));
    expect(await probeConnections()).toBe(1);

    link.stall();
    // Leaves every connection of the serving pool waiting on a dead socket.
    const stalled = snapshots();
    expect(await probe("/readyz")).toEqual([503, 503]);
    expect(await probe("/healthz")).toEqual([200, 200]);
    // The stalled sockets never answer again; new ones must replace them.
    link.up();
    await recovers();
    expect(await snapshot()).toBe(200);
    await stalled;

    link.cut();
    expect(await probe("/readyz")).toEqual([503, 503]);
    expect(await probe("/healthz")).toEqual([200, 200]);
    link.up();
    await recovers();
    expect(await snapshot()).toBe(200);
  } finally {
    await started.stop();
    vi.unstubAllEnvs();
    await observer.$disconnect();
    await link.close();
    await database.drop();
  }
});

/**
 * Records, inside PostgreSQL, which session wrote each deployment row and the
 * idle transaction limit that session had.
 */
async function recordWriters(pool: ReturnType<typeof createFlagsPool>) {
  await pool.query(`
    CREATE TABLE writer (sequence serial, pid int, idle_limit text);
    CREATE FUNCTION record_writer() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      INSERT INTO writer (pid, idle_limit) VALUES (
        pg_backend_pid(),
        current_setting('idle_in_transaction_session_timeout'));
      RETURN NEW;
    END $$;
    CREATE TRIGGER record_writer AFTER UPDATE ON deployment
      FOR EACH ROW EXECUTE FUNCTION record_writer();`);
  return async () => {
    const { rows } = await pool.query<{ pid: number; idle_limit: string }>(
      "SELECT pid, idle_limit FROM writer ORDER BY sequence DESC LIMIT 1",
    );
    return rows[0];
  };
}

test("the server's writes run in sessions with an idle transaction limit", async () => {
  const database = await createMigratedTestDatabase();
  const actor = { kind: "system", id: "seed" } as const;
  const store = await PostgresFlagsStore.open(database.databaseUrl);
  const observer = createFlagsPool(database.databaseUrl, { max: 1 });
  try {
    await store.seedFromInventory(actor);
    const lastWriter = await recordWriters(observer);
    await store.apply("scout/prod", 1, [], actor);
    const writer = await lastWriter();
    expect(writer?.idle_limit).toBe("5s");
  } finally {
    await store.close();
    await observer.end();
    await database.drop();
  }
});

test("a write that waits too long on a lock is cancelled, and the same connection serves the next one", async () => {
  const database = await createMigratedTestDatabase();
  const actor = { kind: "system", id: "seed" } as const;
  const store = await PostgresFlagsStore.open(database.databaseUrl);
  const holder = createFlagsPool(database.databaseUrl, { max: 1 });
  const observer = createFlagsPool(database.databaseUrl, { max: 1 });
  try {
    await store.seedFromInventory(actor);
    const lastWriter = await recordWriters(observer);
    const lock = await holder.connect();
    await lock.query("BEGIN");
    await lock.query(
      "SELECT 1 FROM deployment WHERE id = 'scout/prod' FOR UPDATE",
    );
    const startedAt = performance.now();
    const cancelled = expect(
      store.apply("scout/prod", 1, [], actor),
    ).rejects.toThrow();
    const waitingPid = await vi.waitFor(async () => {
      const { rows } = await observer.query<{ pid: number }>(
        `SELECT pid FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'`,
      );
      expect(rows).toHaveLength(1);
      return rows[0]?.pid;
    });
    await cancelled;
    expect(performance.now() - startedAt).toBeLessThan(
      FLAGS_SERVING_LIMITS.query_timeout + 2000,
    );
    await lock.query("ROLLBACK");
    lock.release();
    expect(await store.apply("scout/prod", 1, [], actor)).toEqual({
      ok: true,
      revision: 2,
    });
    const writer = await lastWriter();
    expect(writer?.pid).toBe(waitingPid);
  } finally {
    await store.close();
    await observer.end();
    await holder.end();
    await database.drop();
  }
});

test("the pool drops a connection released inside an open transaction", async () => {
  const database = await createMigratedTestDatabase();
  const pool = createFlagsPool(database.databaseUrl);
  try {
    const settled = await pool.connect();
    await settled.query("BEGIN");
    await settled.query("COMMIT");
    settled.release();
    expect(pool.totalCount).toBe(1);

    const open = await pool.connect();
    await open.query("BEGIN");
    // What the Prisma adapter does after a ROLLBACK that got no answer.
    open.release();
    expect(pool.totalCount).toBe(0);
  } finally {
    await pool.end();
    await database.drop();
  }
});
