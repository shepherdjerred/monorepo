/**
 * Serves the built console (`dist/client`) from a disposable PostgreSQL
 * database. Every catalog feed answers with two canned RSS items. Used by
 * the console audit (`packages/console-audit`) and for local look checks:
 *
 *   bun src/fixture-server.ts <port>
 *
 * The console trusts a loopback proxy that sends
 * `tailscale-user-login: fixture@example.com`.
 */
import { createConsoleClient } from "@shepherdjerred/console-server/caller";
import type { AppRouter } from "@shepherdjerred/feeds/trpc-contract";
import { startServer } from "./server.ts";
import { createMigratedTestDatabase } from "./server/postgres/test-database.ts";

const FIXTURE_LOGIN = "fixture@example.com";
const MACHINE_TOKEN = "fixture-machine-token";

const port = Number(Bun.argv[2] ?? Bun.env["PORT"] ?? "7430");
if (!Number.isSafeInteger(port) || port < 0 || port > 65_535) {
  throw new Error("Port must be a valid TCP port");
}

function fixtureFeed(url: string, nowSeconds: number): string {
  const host = new URL(url).hostname;
  const items = [1, 2].map((index) => {
    const published = new Date((nowSeconds - index * 3600) * 1000);
    return `<item>
      <title>Fixture entry ${String(index)} from ${host}</title>
      <link>https://${host}/fixture/${String(index)}</link>
      <guid>${url}#fixture-${String(index)}</guid>
      <pubDate>${published.toUTCString()}</pubDate>
      <description>A fixture paragraph for the ${host} feed.</description>
    </item>`;
  });
  return `<?xml version="1.0"?><rss version="2.0"><channel>
    <title>${host}</title><link>https://${host}/</link>
    ${items.join("")}
  </channel></rss>`;
}

const database = await createMigratedTestDatabase();
const starting = startServer(port, "127.0.0.1", {
  env: {
    DATABASE_URL: database.databaseUrl,
    FEEDS_TRUSTED_PROXIES: "127.0.0.1",
    FEEDS_OPERATOR_LOGINS: FIXTURE_LOGIN,
    FEEDS_MACHINE_TOKEN: MACHINE_TOKEN,
  },
  fetchFeed: (url) =>
    Promise.resolve({
      status: 200,
      finalUrl: url,
      headers: new Headers({ "content-type": "application/rss+xml" }),
      body: fixtureFeed(url, Math.floor(Date.now() / 1000)),
    }),
});

async function seed(): Promise<void> {
  const server = await starting;
  const client = createConsoleClient<AppRouter>({
    url: `http://127.0.0.1:${String(server.port)}`,
    token: MACHINE_TOKEN,
    timeoutMs: 60_000,
  });
  await client.internal.refresh.mutate();
  console.warn(`feeds fixture server on :${String(server.port)}`);
}

const seeding = seed();

async function stop(): Promise<void> {
  try {
    // A shutdown during boot must let the refresh finish its transactions.
    const [server] = await Promise.allSettled([starting, seeding]);
    if (server.status === "fulfilled") await server.value.stop(true);
  } finally {
    await database.drop();
  }
}

let stopping: Promise<void> | undefined;
function stopFixture(): Promise<void> {
  stopping ??= stop();
  return stopping;
}

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void stopFixture();
  });
}

try {
  await seeding;
} catch (error: unknown) {
  await stopFixture();
  throw error;
}
