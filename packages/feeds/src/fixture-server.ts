/**
 * Serves the built console (`dist/client`) with fixture entries and no
 * network: every catalog feed answers with two canned RSS items. Used by the
 * console audit (`packages/console-audit`) and for local look checks:
 *
 *   bun src/fixture-server.ts <port>
 *
 * The console trusts a loopback proxy that sends
 * `tailscale-user-login: fixture@example.com`.
 */
import { startServer } from "./server.ts";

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

const server = await startServer(port, "127.0.0.1", {
  env: {
    FEEDS_DATABASE_PATH: ":memory:",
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

const refresh = await fetch(
  `http://127.0.0.1:${String(server.port)}/internal/refresh`,
  { method: "POST", headers: { authorization: `Bearer ${MACHINE_TOKEN}` } },
);
if (!refresh.ok) {
  throw new Error(`fixture refresh failed: ${String(refresh.status)}`);
}
console.warn(`feeds fixture server on :${String(server.port)}`);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.once(signal, () => {
    void server.stop(true);
  });
}
