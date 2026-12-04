/**
 * The audit page loads each console in an iframe on another origin. Several
 * console servers send `X-Frame-Options: SAMEORIGIN` (Hono's secure headers),
 * which a browser enforces whatever its flags, so every console is reached
 * through this local proxy. It forwards each request unchanged apart from the
 * console's fixture identity headers, drops only the frame-blocking response
 * headers, and serves axe-core under a reserved path so the audit can load it
 * into the console's own document without loosening its script policy.
 */
import { AXE_PATH } from "./views.ts";

export type AuditProxy = {
  readonly origin: string;
  readonly stop: () => Promise<void>;
};

/** A CSP without `frame-ancestors`, or null when nothing else remains. */
export function withoutFrameAncestors(policy: string): string | null {
  const kept = policy
    .split(";")
    .map((directive) => directive.trim())
    .filter(
      (directive) =>
        directive.length > 0 &&
        !directive.toLowerCase().startsWith("frame-ancestors"),
    );
  return kept.length === 0 ? null : kept.join("; ");
}

export function frameableHeaders(headers: Headers): Headers {
  const result = new Headers(headers);
  result.delete("x-frame-options");
  const policy = result.get("content-security-policy");
  if (policy !== null) {
    const kept = withoutFrameAncestors(policy);
    if (kept === null) result.delete("content-security-policy");
    else result.set("content-security-policy", kept);
  }
  // fetch() has already decoded the body.
  result.delete("content-encoding");
  result.delete("content-length");
  return result;
}

export function startProxy(
  upstream: string,
  axeSource: string,
  requestHeaders: Readonly<Record<string, string>> = {},
): AuditProxy {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(request) {
      const url = new URL(request.url);
      if (url.pathname === AXE_PATH) {
        return new Response(axeSource, {
          headers: { "content-type": "text/javascript; charset=utf-8" },
        });
      }
      const headers = new Headers(request.headers);
      headers.delete("host");
      for (const [name, value] of Object.entries(requestHeaders)) {
        headers.set(name, value);
      }
      const response = await fetch(
        new URL(`${url.pathname}${url.search}`, upstream),
        {
          method: request.method,
          headers,
          body: request.body,
          redirect: "manual",
          // A closed iframe ends its event streams upstream too.
          signal: request.signal,
        },
      );
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: frameableHeaders(response.headers),
      });
    },
  });
  return {
    origin: `http://127.0.0.1:${String(server.port)}`,
    stop: () => server.stop(true),
  };
}
