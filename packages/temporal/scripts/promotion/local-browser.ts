import { resolveBrowserPaths } from "@shepherdjerred/browser/protocol/paths.ts";

const REQUEST_LIMIT_SECONDS = 120;

/**
 * Connects promotion to this computer's browser daemon, which listens on a
 * private Unix socket. Promotion speaks HTTP with a token, so this forwards
 * `/v1` from a loopback port under a token that exists only for this run.
 */
export async function connectLocalPromotionBrowser(
  socketPath = resolveBrowserPaths().socketPath,
): Promise<{ baseUrl: string; token: string; close: () => Promise<void> }> {
  const forward = (request: Request, address: URL) =>
    fetch(`http://localhost${address.pathname}${address.search}`, {
      unix: socketPath,
      method: request.method,
      headers: { "content-type": "application/json" },
      body: request.body,
      signal: request.signal,
    });
  const status = await fetch("http://localhost/status", {
    unix: socketPath,
    signal: AbortSignal.timeout(5000),
  }).catch(() => null);
  if (status?.ok !== true)
    throw new Error(
      "The local browser daemon is not running. Start it with: toolkit browser daemon start",
    );
  const token = crypto.randomUUID();
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: REQUEST_LIMIT_SECONDS,
    fetch: (request) => {
      const address = new URL(request.url);
      if (request.headers.get("authorization") !== `Bearer ${token}`)
        return new Response("unauthorized", { status: 401 });
      return address.pathname.startsWith("/v1/")
        ? forward(request, address)
        : new Response("not found", { status: 404 });
    },
  });
  return {
    baseUrl: server.url.origin,
    token,
    close: async () => {
      await server.stop(true);
    },
  };
}
