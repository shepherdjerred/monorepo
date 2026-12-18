import { afterEach, describe, expect, it } from "vitest";
import {
  type Answer,
  eventually,
  silentPostgres,
} from "#testing/silent-postgres.ts";
import {
  CATALOG_TRANSACTION_TIMEOUT_MS,
  TRANSACTION_OPTIONS,
  createPool,
  poolConfig,
} from "./database.ts";

const cleanup: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const step of cleanup.splice(0).toReversed()) await step();
});

describe("database pool configuration", () => {
  const config = poolConfig("postgresql://delivery@db/delivery");

  it("probes quiet sockets so a vanished peer is noticed", () => {
    expect(config).toMatchObject({
      keepAlive: true,
      keepAliveInitialDelayMillis: 10_000,
      idleTimeoutMillis: 10_000,
      options: "-c timezone=UTC",
      max: 25,
    });
  });

  it("bounds acquisition by Prisma's transaction wait", () => {
    expect(config.connectionTimeoutMillis).toBe(TRANSACTION_OPTIONS.maxWait);
  });

  it("lets the server cancel a slow statement before the client gives up on the socket", () => {
    expect(config.statement_timeout).toBe(CATALOG_TRANSACTION_TIMEOUT_MS);
    expect(config.idle_in_transaction_session_timeout).toBe(
      CATALOG_TRANSACTION_TIMEOUT_MS,
    );
    expect(config.query_timeout).toBeGreaterThan(
      CATALOG_TRANSACTION_TIMEOUT_MS,
    );
    expect(TRANSACTION_OPTIONS.timeout).toBeLessThan(
      CATALOG_TRANSACTION_TIMEOUT_MS,
    );
  });
});

const transactions = (sql: string): Answer | undefined => {
  if (sql === "BEGIN") return { tag: "BEGIN", status: "T" };
  if (sql === "COMMIT") return { tag: "COMMIT", status: "I" };
  return undefined;
};

async function poolOnPeer() {
  const peer = await silentPostgres({ greet: true, answer: transactions });
  cleanup.push(peer.close);
  const pool = createPool(peer.url);
  cleanup.push(() => pool.end());
  return { peer, pool };
}

describe("database pool release", () => {
  it("keeps a client that settled its transaction", async () => {
    const { pool } = await poolOnPeer();
    const client = await pool.connect();
    await client.query("BEGIN");
    await client.query("COMMIT");
    client.release();
    expect(pool.totalCount).toBe(1);
    expect(pool.idleCount).toBe(1);
  });

  it("closes a client released inside an open transaction", async () => {
    const { peer, pool } = await poolOnPeer();
    const client = await pool.connect();
    await client.query("BEGIN");
    // What the Prisma adapter does after a ROLLBACK that never came back.
    client.release();
    expect(pool.totalCount).toBe(0);
    await eventually(() => peer.open() === 0);
  });
});
