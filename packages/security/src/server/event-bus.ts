/**
 * In-process fan-out of committed changes to `/events/stream` subscribers.
 * Hub runs as a single replica, so every writer and every stream share this
 * process.
 */
import { createEventBus } from "@shepherdjerred/console-server";
import type { SecurityStreamFrame } from "#shared/contract.ts";

export function createSecurityEventBus() {
  return createEventBus<SecurityStreamFrame>({
    errorEventName: "security_stream_listener_failed",
  });
}

export type SecurityEventBus = ReturnType<typeof createSecurityEventBus>;
