/**
 * In-process fan-out of committed changes to `/events/stream` subscribers.
 * Hub runs as a single replica, so every writer and every stream share this
 * process.
 */
import type { SecurityStreamFrame } from "#shared/contract.ts";

export type SecurityEventBus = {
  readonly publish: (frame: SecurityStreamFrame) => void;
  /** Returns the unsubscribe function. */
  readonly subscribe: (
    listener: (frame: SecurityStreamFrame) => void,
  ) => () => void;
  readonly subscriberCount: () => number;
};

export function createSecurityEventBus(): SecurityEventBus {
  const listeners = new Set<(frame: SecurityStreamFrame) => void>();
  return {
    publish: (frame) => {
      for (const listener of listeners) {
        try {
          listener(frame);
        } catch (error: unknown) {
          console.error(
            JSON.stringify({
              level: "error",
              message: "security_stream_listener_failed",
              error: error instanceof Error ? error.message : String(error),
            }),
          );
        }
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    subscriberCount: () => listeners.size,
  };
}
