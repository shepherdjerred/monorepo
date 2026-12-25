import type { ShutdownParts } from "./shutdown.ts";

const idle = () => Promise.resolve();

/** Parts for Delivery's real shutdown steps, idle except for `overrides`. */
export function shutdownParts(
  overrides: Partial<ShutdownParts> = {},
): ShutdownParts {
  return {
    drain: { untilDrained: idle },
    imageRefreshListener: idle,
    streams: new AbortController(),
    server: { stop: idle },
    changeFeed: { stop: idle },
    database: { $disconnect: idle },
    featureFlags: idle,
    errorReporting: idle,
    tracing: { shutdown: idle },
    ...overrides,
  };
}
