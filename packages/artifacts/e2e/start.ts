/**
 * Boots the fake service on two loopback listeners: the app origin (SPA,
 * `/trpc`, `/api`) and the content origin on an ephemeral port. Different
 * ports make different origins, which is all the sandbox needs here.
 */
import path from "node:path";
import { readConsoleIndex } from "@shepherdjerred/console-server";
import { appPolicy } from "#domain/csp.ts";
import { createFakeService, type FakeService } from "./fake-service.ts";
import type { FakeServiceOptions } from "./fake-types.ts";

const CLIENT_DIST = path.resolve(import.meta.dir, "../dist/client");

const PLACEHOLDER_INDEX = `<!doctype html>
<html lang="en">
  <head><meta charset="utf-8" /><title>Artifacts (placeholder)</title></head>
  <body><main><h1>Artifacts</h1><p>dist/client/index.html is missing; run the Vite build.</p></main></body>
</html>
`;

/** One request the app listener received, as the app's own handler would see it. */
export type LoggedRequest = {
  readonly method: string;
  readonly path: string;
  readonly site: string | null;
  readonly mode: string | null;
  readonly dest: string | null;
};

export type E2eServer = {
  readonly appOrigin: string;
  readonly contentOrigin: string;
  readonly service: FakeService;
  readonly stop: () => Promise<void>;
};

async function serveStatic(
  pathname: string,
  contentOrigin: string,
): Promise<Response> {
  const root = CLIENT_DIST;
  const candidate = path.join(root, decodeURIComponent(pathname));
  if (candidate !== path.join(root, "index.html")) {
    if (candidate.startsWith(root + path.sep)) {
      const file = Bun.file(candidate);
      if (await file.exists()) return new Response(file);
    }
    if (pathname.startsWith("/assets/") || path.extname(pathname) !== "")
      return new Response("not found", { status: 404 });
  }
  const index = await readConsoleIndex(root);
  return new Response(index ?? PLACEHOLDER_INDEX, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Security-Policy": appPolicy(contentOrigin),
    },
  });
}

/** Settling is off by default so a specs' comment is claimable at once. */
export function startE2eServer(
  appPort: number,
  options?: FakeServiceOptions,
): E2eServer {
  const service = createFakeService(options ?? { settleMs: 0 });
  const requests: LoggedRequest[] = [];
  const content = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: (request) => service.contentFetch(request),
  });
  const app = Bun.serve({
    hostname: "127.0.0.1",
    port: appPort,
    // Streams stay open; the heartbeat keeps them alive but never rely on it.
    idleTimeout: 0,
    async fetch(request) {
      const { pathname } = new URL(request.url);
      if (pathname === "/readyz" || pathname === "/healthz")
        return new Response("ok");
      // The request log: every other request that reaches the app listener is
      // recorded before any handler runs, so a spec can prove a request never
      // arrived. The log and its reset are the only routes that are not logged.
      if (pathname === "/api/_e2e/requests") {
        if (request.method !== "DELETE") return Response.json(requests);
        requests.length = 0;
        return new Response(null, { status: 204 });
      }
      requests.push({
        method: request.method,
        path: pathname,
        site: request.headers.get("Sec-Fetch-Site"),
        mode: request.headers.get("Sec-Fetch-Mode"),
        dest: request.headers.get("Sec-Fetch-Dest"),
      });
      if (pathname.startsWith("/_"))
        return new Response("not found", { status: 404 });
      const served = await service.appFetch(request);
      if (served !== null) return served;
      return request.method === "GET" || request.method === "HEAD"
        ? serveStatic(pathname, `http://127.0.0.1:${String(content.port)}`)
        : new Response("method not allowed", { status: 405 });
    },
  });
  const appOrigin = `http://127.0.0.1:${String(app.port)}`;
  const contentOrigin = `http://127.0.0.1:${String(content.port)}`;
  service.configure({ app: appOrigin, content: contentOrigin });
  return {
    appOrigin,
    contentOrigin,
    service,
    async stop() {
      await app.stop(true);
      await content.stop(true);
    },
  };
}
