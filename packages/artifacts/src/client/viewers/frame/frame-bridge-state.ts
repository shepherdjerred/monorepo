import type {
  BridgeHost,
  FrameMessage,
  RateLimiter,
} from "#client/viewers/bridge-protocol.ts";
import type { ViewerMode, ViewerStateBridge } from "#client/viewers/types.ts";

export type StateMessage = Extract<
  FrameMessage,
  { t: "stateReady" | "stateSet" | "stateSubmit" }
>;

export function sendStateSnapshot(
  host: BridgeHost | null,
  bridge: ViewerStateBridge | null | undefined,
): void {
  if (host === null || bridge === null || bridge === undefined) return;
  host.send({
    ab: 1,
    t: "state",
    data: bridge.data,
    revision: bridge.revision,
    submittedRev: bridge.submittedRev,
  });
}

/**
 * Handles state-related bridge messages from an opaque-origin iframe,
 * enforcing active focus mode and a dedicated write rate limiter.
 */
export function dispatchFrameStateMessage(options: {
  readonly message: StateMessage;
  readonly host: BridgeHost;
  readonly mode: ViewerMode;
  readonly active: boolean;
  readonly bridge: ViewerStateBridge | null | undefined;
  readonly writeLimiter: RateLimiter;
}): void {
  const { message, host, mode, active, bridge, writeLimiter } = options;
  if (message.t === "stateReady") {
    if (mode === "focus") {
      bridge?.onInteractive();
      sendStateSnapshot(host, bridge);
    }
    return;
  }
  if (message.t === "stateSubmit") {
    if (active && mode === "focus") {
      bridge?.onRequestSubmit(message.summary);
    }
    return;
  }
  if (!active || mode !== "focus" || bridge === null || bridge === undefined) {
    host.send({
      ab: 1,
      t: "stateAck",
      ok: false,
      revision: bridge?.revision ?? null,
      error: "Frame is not active",
    });
    return;
  }
  if (!writeLimiter.accept()) {
    host.send({
      ab: 1,
      t: "stateAck",
      ok: false,
      revision: bridge.revision,
      error: "Too many state updates",
    });
    return;
  }
  bridge.onPatch(message.mode, message.data, (ack) => {
    host.send({ ab: 1, t: "stateAck", ...ack });
  });
}
