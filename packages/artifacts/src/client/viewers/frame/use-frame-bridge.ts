import { useEffect, useRef, useState, type RefObject } from "react";
import type { DocState, Point } from "#client/lib/geometry.ts";
import { nextDocState } from "#client/viewers/doc-state.ts";
import {
  createBridgeHost,
  createRateLimiter,
  STATE_WRITE_RATE,
  type BridgeHost,
  type FrameMessage,
  type FrameMode,
} from "#client/viewers/bridge-protocol.ts";
import type {
  ViewerMode,
  ViewerProps,
  ViewerStateBridge,
} from "#client/viewers/types.ts";
import {
  dispatchFrameStateMessage,
  sendStateSnapshot,
} from "./frame-bridge-state.ts";

/** The client point of a position the frame reported in its own (unscaled) pixels. */
function frameClientPoint(
  frame: HTMLIFrameElement | null,
  at: { readonly x: number; readonly y: number },
): Point | null {
  if (frame === null) return null;
  const rect = frame.getBoundingClientRect();
  const width = frame.offsetWidth;
  const scale = width > 0 ? rect.width / width : 1;
  return { x: rect.left + at.x * scale, y: rect.top + at.y * scale };
}

function forwardHostInput(
  frame: HTMLIFrameElement | null,
  forward: ViewerProps["onHostInput"],
  message: Extract<FrameMessage, { t: "wheel" | "gesture" }>,
): void {
  const client = frameClientPoint(frame, message);
  if (client === null || forward === undefined) return;
  forward(
    message.t === "wheel"
      ? {
          type: "wheel",
          dx: message.dx,
          dy: message.dy,
          ctrl: message.ctrl,
          client,
        }
      : { type: "gesture", scale: message.scale, client },
  );
}

/**
 * Manages the host half of the opaque-origin iframe bridge: connects on
 * `hello`, tracks reported document layout, synchronizes frame mode and
 * persisted state snapshots, and forwards host wheel/gesture/key/probe events.
 */
export function useFrameBridge(options: {
  readonly frameRef: RefObject<HTMLIFrameElement | null>;
  readonly artifactTitle: string;
  readonly versionId: string;
  readonly entryPath: string;
  readonly prefixPathname: string;
  readonly mode: ViewerMode;
  readonly active: boolean;
  readonly scale: number;
  readonly state: ViewerStateBridge | null | undefined;
  readonly onViewChange: () => void;
  readonly onHostInput: ViewerProps["onHostInput"];
}) {
  const {
    frameRef,
    artifactTitle,
    versionId,
    entryPath,
    prefixPathname,
    mode,
    active,
    scale,
    state,
    onViewChange,
    onHostInput,
  } = options;

  const bridgeRef = useRef<BridgeHost | null>(null);
  const [doc, setDoc] = useState<DocState | null>(null);
  const docRef = useRef<DocState | null>(null);
  const probesRef = useRef(
    new Map<number, (point: Extract<FrameMessage, { t: "point" }>) => void>(),
  );
  const hostInputRef = useRef(onHostInput);
  hostInputRef.current = onHostInput;
  const stateRef = useRef(state);
  stateRef.current = state;
  const activeRef = useRef(active);
  activeRef.current = active;
  const modePropRef = useRef(mode);
  modePropRef.current = mode;

  const frameMode: FrameMode = active ? mode : "inert";
  const modeRef = useRef({ mode: frameMode, scale });
  modeRef.current = { mode: frameMode, scale };

  useEffect(() => {
    const frame = frameRef.current;
    if (frame === null) return;
    let writeLimiter = createRateLimiter(STATE_WRITE_RATE);
    const host = createBridgeHost(frame, () => modeRef.current, {
      onConnected() {
        writeLimiter = createRateLimiter(STATE_WRITE_RATE);
        sendStateSnapshot(bridgeRef.current, stateRef.current);
      },
      onMessage(message) {
        const next = nextDocState(docRef.current, message, {
          entryPath,
          prefixPathname,
        });
        if (next !== null) {
          docRef.current = next;
          setDoc(next);
          onViewChange();
          return;
        }
        switch (message.t) {
          case "key":
            document.dispatchEvent(
              new KeyboardEvent("keydown", { key: message.k, bubbles: true }),
            );
            break;
          case "point":
            probesRef.current.get(message.id)?.(message);
            break;
          case "error":
            console.warn(
              `Artifact "${artifactTitle}" reported an error`,
              message.message,
            );
            break;
          case "wheel":
          case "gesture":
            forwardHostInput(frameRef.current, hostInputRef.current, message);
            break;
          case "stateReady":
          case "stateSet":
          case "stateSubmit":
            dispatchFrameStateMessage({
              message,
              host,
              mode: modePropRef.current,
              active: activeRef.current,
              bridge: stateRef.current,
              writeLimiter,
            });
            break;
          case "drawn":
          case "scroll":
          case "nav":
            break;
        }
      },
    });
    bridgeRef.current = host;
    const onWindowMessage = (event: MessageEvent): void => {
      host.handleWindowMessage(event);
    };
    window.addEventListener("message", onWindowMessage);
    return () => {
      window.removeEventListener("message", onWindowMessage);
      host.dispose();
      bridgeRef.current = null;
    };
  }, [
    frameRef,
    artifactTitle,
    entryPath,
    versionId,
    prefixPathname,
    onViewChange,
  ]);

  const stateData = state?.data;
  const stateRevision = state?.revision;
  const stateSubmittedRev = state?.submittedRev;
  useEffect(() => {
    if (
      stateData === undefined ||
      stateRevision === undefined ||
      stateSubmittedRev === undefined
    )
      return;
    bridgeRef.current?.send({
      ab: 1,
      t: "state",
      data: stateData,
      revision: stateRevision,
      submittedRev: stateSubmittedRev,
    });
  }, [stateData, stateRevision, stateSubmittedRev]);

  useEffect(() => {
    bridgeRef.current?.send({ ab: 1, t: "mode", mode: frameMode });
  }, [frameMode]);

  return { bridgeRef, doc, docRef, probesRef };
}
