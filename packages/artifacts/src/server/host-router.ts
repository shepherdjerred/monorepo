import type { FetchHandler } from "@shepherdjerred/console-server";

export type HostHandlers = {
  appHost: string;
  contentHost: string;
  content: FetchHandler;
  internal: FetchHandler;
};

/** The `Host` of an origin, as a client sends it (port included when set). */
export function hostOf(origin: string): string {
  return new URL(origin).host.toLowerCase();
}

/**
 * One listener, three host classes. The app and content hosts are named by
 * bootstrap configuration; any other `Host` (service DNS, a pod IP) is the
 * internal class, which serves health, readiness, metrics and maintenance.
 * The app host is the console app, so it is not claimed here.
 */
export function routeByHost(handlers: HostHandlers) {
  return (request: Request): FetchHandler | undefined => {
    const host = (request.headers.get("host") ?? "").toLowerCase();
    if (host === handlers.appHost) return undefined;
    return host === handlers.contentHost ? handlers.content : handlers.internal;
  };
}
