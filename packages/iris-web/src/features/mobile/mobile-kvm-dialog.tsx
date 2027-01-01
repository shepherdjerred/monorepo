import {
  ExternalLink,
  Loader2,
  Monitor,
  RefreshCw,
  WifiOff,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState, type RefObject } from "react";
import { useModalDialogSync } from "#src/features/mobile/mobile-hooks.ts";
import {
  clampPipBounds,
  computeNextPipBounds,
  heightForPipWidth,
  KVM_PIP_ASPECT_RATIO,
  KVM_PIP_HEADER_PX,
  KVM_PIP_MARGIN_PX,
  KVM_PIP_STORAGE_KEY,
  type PipBounds,
  type ResizeEdge,
} from "#src/features/shell/kvm-pip-bounds.ts";
import {
  closeAnimatedDialog,
  DIALOG_LIGHT_DISMISS_ATTRS,
} from "#src/features/shell/menu-hooks.tsx";

type KvmLoadState = "connecting" | "loaded" | "offline";
type TopResizeEdge = "n" | "nw" | "ne";
export type KvmResizeEdge = ResizeEdge | TopResizeEdge;
export type KvmDragSession =
  | {
      readonly kind: "move";
      readonly startX: number;
      readonly startY: number;
      readonly origin: PipBounds;
    }
  | {
      readonly kind: "resize";
      readonly edge: KvmResizeEdge;
      readonly startX: number;
      readonly startY: number;
      readonly origin: PipBounds;
    };

const KVM_LOAD_TIMEOUT_MS = 12_000;
const KVM_PIP_MIN_WIDTH = 360;

export function persistPipBounds(next: PipBounds): void {
  try {
    globalThis.localStorage.setItem(KVM_PIP_STORAGE_KEY, JSON.stringify(next));
  } catch {
    // Ignore storage quota errors.
  }
}

function computeTopEdgeBounds(
  edge: TopResizeEdge,
  origin: PipBounds,
  dx: number,
  dy: number,
): PipBounds {
  const vw = globalThis.innerWidth || 1440;
  const vh = globalThis.innerHeight || 900;
  const originRight = origin.x + origin.width;
  const originBottom = origin.y + origin.height;
  const widthFromY = Math.round(
    (Math.max(1, origin.height - KVM_PIP_HEADER_PX) - dy) *
      KVM_PIP_ASPECT_RATIO,
  );
  const rawW =
    edge === "n"
      ? widthFromY
      : Math.abs(dx) >= Math.abs(dy * KVM_PIP_ASPECT_RATIO)
        ? edge === "ne"
          ? origin.width + dx
          : origin.width - dx
        : widthFromY;
  const maxByVw = vw - KVM_PIP_MARGIN_PX * 2;
  const maxByVh = Math.floor(
    Math.max(180, vh - KVM_PIP_MARGIN_PX * 2 - KVM_PIP_HEADER_PX) *
      KVM_PIP_ASPECT_RATIO,
  );
  const maxByTop = Math.floor(
    Math.max(180, originBottom - KVM_PIP_MARGIN_PX - KVM_PIP_HEADER_PX) *
      KVM_PIP_ASPECT_RATIO,
  );
  const maxByEdge =
    edge === "nw"
      ? originRight - KVM_PIP_MARGIN_PX
      : edge === "ne"
        ? vw - KVM_PIP_MARGIN_PX - origin.x
        : maxByVw;
  const maxW = Math.max(
    KVM_PIP_MIN_WIDTH,
    Math.min(maxByVw, maxByVh, maxByTop, maxByEdge),
  );
  const width = Math.min(maxW, Math.max(KVM_PIP_MIN_WIDTH, Math.round(rawW)));
  const height = heightForPipWidth(width);
  const x =
    edge === "nw"
      ? originRight - width
      : edge === "ne"
        ? origin.x
        : Math.min(origin.x, vw - width - KVM_PIP_MARGIN_PX);
  return clampPipBounds({ x, y: originBottom - height, width, height });
}

function computeKvmNextBounds(
  drag: KvmDragSession,
  clientX: number,
  clientY: number,
): PipBounds {
  if (drag.kind === "move") return computeNextPipBounds(drag, clientX, clientY);
  if (drag.edge === "n" || drag.edge === "nw" || drag.edge === "ne") {
    return computeTopEdgeBounds(
      drag.edge,
      drag.origin,
      clientX - drag.startX,
      clientY - drag.startY,
    );
  }
  return computeNextPipBounds(
    {
      kind: "resize",
      edge: drag.edge,
      startX: drag.startX,
      startY: drag.startY,
      origin: drag.origin,
    },
    clientX,
    clientY,
  );
}

export function attachKvmPointerDrag(opts: {
  readonly session: KvmDragSession;
  readonly captureTarget: HTMLElement;
  readonly pointerId: number;
  readonly onBounds: (next: PipBounds) => void;
  readonly onEnd: () => void;
}): () => void {
  const { session, captureTarget, pointerId, onBounds, onEnd } = opts;
  let captured: boolean;
  try {
    captureTarget.setPointerCapture(pointerId);
    captured = true;
  } catch {
    captured = false;
  }
  const target: EventTarget = captured ? captureTarget : globalThis;
  let finished = false;
  const onMove = (event: Event) => {
    if (event instanceof PointerEvent) {
      onBounds(computeKvmNextBounds(session, event.clientX, event.clientY));
    }
  };
  const cleanup = () => {
    target.removeEventListener("pointermove", onMove);
    target.removeEventListener("pointerup", finish);
    target.removeEventListener("pointercancel", finish);
    captureTarget.removeEventListener("lostpointercapture", finish);
    globalThis.removeEventListener("blur", finish);
    try {
      if (captureTarget.hasPointerCapture(pointerId)) {
        captureTarget.releasePointerCapture(pointerId);
      }
    } catch {
      // Ignore release errors after unmount or pointer loss.
    }
  };
  const finish = () => {
    if (finished) return;
    finished = true;
    cleanup();
    onEnd();
  };
  target.addEventListener("pointermove", onMove);
  target.addEventListener("pointerup", finish);
  target.addEventListener("pointercancel", finish);
  captureTarget.addEventListener("lostpointercapture", finish);
  globalThis.addEventListener("blur", finish);
  return cleanup;
}

export function useKvmIframeMount(
  frameHostRef: RefObject<HTMLDivElement | null>,
  open: boolean,
  kvmEmbedUrl: string | null,
  reloadNonce: number,
): KvmLoadState {
  const [loadState, setLoadState] = useState<KvmLoadState>("connecting");

  // Mount the cross-origin (:8444) operator-gated NanoKVM Pro frame imperatively
  // while open (kept mounted during minimize so WebRTC restores instantaneously).
  useEffect(() => {
    const host = frameHostRef.current;
    if (host === null || !open || kvmEmbedUrl === null) return;
    setLoadState("connecting");
    let embedOrigin: string | null = null;
    try {
      embedOrigin = new URL(kvmEmbedUrl).origin;
    } catch {
      embedOrigin = null;
    }
    const frame = document.createElement("iframe");
    frame.title = "Jobs Desktop (NanoKVM Pro)";
    frame.src = kvmEmbedUrl;
    frame.className = "iris-kvm-frame";
    frame.referrerPolicy = "no-referrer";
    frame.allow = "clipboard-read; clipboard-write; fullscreen; autoplay";

    const timeoutId = setTimeout(() => {
      setLoadState((prev) => (prev === "connecting" ? "offline" : prev));
    }, KVM_LOAD_TIMEOUT_MS);
    const onLoad = () => {
      clearTimeout(timeoutId);
      setLoadState("loaded");
      frame.focus();
    };
    const onError = () => {
      clearTimeout(timeoutId);
      setLoadState("offline");
    };
    const onMessage = (event: MessageEvent<unknown>) => {
      if (embedOrigin !== null && event.origin !== embedOrigin) return;
      if (
        typeof event.data === "object" &&
        event.data !== null &&
        "type" in event.data &&
        event.data.type === "iris-kvm-focus"
      ) {
        frame.focus();
      }
    };

    frame.addEventListener("load", onLoad);
    frame.addEventListener("error", onError);
    globalThis.addEventListener("message", onMessage);
    host.replaceChildren(frame);
    frame.focus();
    return () => {
      clearTimeout(timeoutId);
      frame.removeEventListener("load", onLoad);
      frame.removeEventListener("error", onError);
      globalThis.removeEventListener("message", onMessage);
      host.replaceChildren();
    };
  }, [frameHostRef, open, kvmEmbedUrl, reloadNonce]);

  return loadState;
}

export function KvmStreamOverlay({
  loadState,
  onRetry,
}: {
  readonly loadState: KvmLoadState;
  readonly onRetry: () => void;
}) {
  if (loadState === "loaded") return null;
  return (
    <div
      className="iris-kvm-overlay"
      role={loadState === "offline" ? "alert" : "status"}
      aria-live="polite"
    >
      {loadState === "connecting" ? (
        <>
          <Loader2 size={20} className="iris-spin" aria-hidden="true" />
          <span>Connecting to Jobs Desktop…</span>
        </>
      ) : (
        <>
          <WifiOff size={20} aria-hidden="true" />
          <span>Jobs Desktop stream timed out or is offline.</span>
          <button
            type="button"
            className="iris-btn iris-btn-sm"
            onClick={onRetry}
          >
            <RefreshCw size={13} aria-hidden="true" /> Retry
          </button>
        </>
      )}
    </div>
  );
}

export function MobileKvmDialog({
  open,
  kvmEmbedUrl,
  onClose,
}: {
  readonly open: boolean;
  readonly kvmEmbedUrl: string;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const frameHostRef = useRef<HTMLDivElement>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  useModalDialogSync(dialogRef, open);
  const loadState = useKvmIframeMount(
    frameHostRef,
    open,
    kvmEmbedUrl,
    reloadNonce,
  );
  const handleReload = () => {
    setReloadNonce((prev) => prev + 1);
  };

  return (
    <dialog
      ref={dialogRef}
      className="iris-kvm-mobile-dialog"
      aria-labelledby={titleId}
      {...DIALOG_LIGHT_DISMISS_ATTRS}
      onClose={() => {
        if (dialogRef.current !== null) dialogRef.current.returnValue = "";
        onClose();
      }}
    >
      <div className="iris-kvm-mobile-inner">
        <header className="iris-kvm-mobile-header">
          <div className="iris-kvm-pip-title">
            <span className="iris-kvm-live-dot" aria-hidden="true" />
            <Monitor size={15} aria-hidden="true" />
            <h1 id={titleId} className="iris-kvm-mobile-title">
              Jobs Desktop · Live
            </h1>
          </div>
          <div className="iris-kvm-mobile-actions">
            <button
              type="button"
              className="iris-kvm-pip-btn iris-kvm-mobile-btn"
              aria-label="Reload NanoKVM stream"
              data-iris-tooltip="Reload"
              onClick={handleReload}
            >
              <RefreshCw size={16} aria-hidden="true" />
            </button>
            <a
              href={kvmEmbedUrl}
              target="_blank"
              rel="noreferrer"
              className="iris-kvm-pip-btn iris-kvm-mobile-btn"
              aria-label="Pop out Jobs NanoKVM Pro in a new tab"
              data-iris-tooltip="Open in new tab"
            >
              <ExternalLink size={16} aria-hidden="true" />
            </a>
            <button
              type="button"
              className="iris-kvm-pip-btn iris-kvm-mobile-btn"
              aria-label="Close Jobs Desktop"
              data-iris-tooltip="Close"
              onClick={() => {
                closeAnimatedDialog(dialogRef.current);
              }}
            >
              <X size={18} aria-hidden="true" />
            </button>
          </div>
        </header>
        <div className="iris-kvm-mobile-body">
          <div ref={frameHostRef} className="iris-kvm-frame-host" />
          <KvmStreamOverlay loadState={loadState} onRetry={handleReload} />
        </div>
      </div>
    </dialog>
  );
}
