/**
 * In-process fan-out of committed changes to `/events/stream` subscribers.
 * Hub runs as a single replica (Recreate strategy), so every writer and every
 * stream share this one process; there is no cross-replica delivery.
 */
import { createEventBus } from "@shepherdjerred/console-server";
import type { IncidentStreamFrame } from "#shared/contract.ts";

export function createIncidentEventBus() {
  return createEventBus<IncidentStreamFrame>({
    errorEventName: "incidents_stream_listener_failed",
  });
}

export type IncidentEventBus = ReturnType<typeof createIncidentEventBus>;
