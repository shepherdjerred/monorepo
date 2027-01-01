import {
  ExternalLink,
  Maximize2,
  Minimize2,
  Minus,
  Monitor,
  RefreshCw,
  X,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { useIsCompactViewport } from "#src/features/mobile/mobile-hooks.ts";
import {
  attachKvmPointerDrag,
  KvmStreamOverlay,
  MobileKvmDialog,
  persistPipBounds,
  useKvmIframeMount,
  type KvmDragSession,
  type KvmResizeEdge,
} from "#src/features/mobile/mobile-kvm-dialog.tsx";
import {
  clampPipBounds,
  defaultPipBounds,
  expandedPipBounds,
  KVM_PIP_MARGIN_PX,
  loadSavedPipBounds,
  type PipBounds,
} from "#src/features/shell/kvm-pip-bounds.ts";

const KVM_RESIZE_EDGES: readonly {
  readonly edge: KvmResizeEdge;
  readonly className: string;
  readonly title?: string;
}[] = [
  { edge: "n", className: "iris-kvm-resize iris-kvm-resize-n" },
  {
    edge: "nw",
    className: "iris-kvm-resize iris-kvm-resize-nw",
    title: "Drag to resize",
  },
  { edge: "ne", className: "iris-kvm-resize iris-kvm-resize-ne" },
  { edge: "e", className: "iris-kvm-resize iris-kvm-resize-e" },
  { edge: "s", className: "iris-kvm-resize iris-kvm-resize-s" },
  { edge: "w", className: "iris-kvm-resize iris-kvm-resize-w" },
  { edge: "sw", className: "iris-kvm-resize iris-kvm-resize-sw" },
  {
    edge: "se",
    className: "iris-kvm-resize iris-kvm-resize-se",
    title: "Drag to resize",
  },
];

function KvmPipHeader(props: {
  readonly titleId: string;
  readonly kvmEmbedUrl: string;
  readonly minimized: boolean;
  readonly expanded: boolean;
  readonly onStartMove: (event: React.PointerEvent<HTMLElement>) => void;
  readonly onToggleMinimize: () => void;
  readonly onToggleExpand: () => void;
  readonly onReload: () => void;
  readonly onClose: () => void;
}) {
  return (
    <header
      className="iris-kvm-pip-header"
      onPointerDown={props.minimized ? undefined : props.onStartMove}
      onDoubleClick={(event) => {
        if (
          event.target instanceof Element &&
          event.target.closest("button, a") !== null
        ) {
          return;
        }
        props.onToggleExpand();
      }}
    >
      <div className="iris-kvm-pip-title">
        <span className="iris-kvm-live-dot" aria-hidden="true" />
        <Monitor size={14} aria-hidden="true" />
        <span id={props.titleId}>Jobs Desktop</span>
      </div>
      <div
        className="iris-kvm-pip-actions"
        onDoubleClick={(event) => {
          event.stopPropagation();
        }}
      >
        <button
          type="button"
          className="iris-kvm-pip-btn"
          aria-label={
            props.minimized ? "Restore Jobs Desktop" : "Minimize Jobs Desktop"
          }
          data-iris-tooltip={props.minimized ? "Restore" : "Minimize"}
          onClick={props.onToggleMinimize}
        >
          {props.minimized ? (
            <Maximize2 size={13} aria-hidden="true" />
          ) : (
            <Minus size={13} aria-hidden="true" />
          )}
        </button>
        {props.minimized ? null : (
          <>
            <button
              type="button"
              className="iris-kvm-pip-btn"
              aria-label={
                props.expanded ? "Restore compact size" : "Expand Jobs Desktop"
              }
              data-iris-tooltip={props.expanded ? "Compact size" : "Expand"}
              onClick={props.onToggleExpand}
            >
              {props.expanded ? (
                <Minimize2 size={13} aria-hidden="true" />
              ) : (
                <Maximize2 size={13} aria-hidden="true" />
              )}
            </button>
            <button
              type="button"
              className="iris-kvm-pip-btn"
              aria-label="Reload NanoKVM stream"
              data-iris-tooltip="Reload"
              onClick={props.onReload}
            >
              <RefreshCw size={13} aria-hidden="true" />
            </button>
            <a
              href={props.kvmEmbedUrl}
              target="_blank"
              rel="noreferrer"
              className="iris-kvm-pip-btn"
              aria-label="Pop out Jobs NanoKVM Pro in a new tab"
              data-iris-tooltip="Open in new tab"
            >
              <ExternalLink size={13} aria-hidden="true" />
            </a>
          </>
        )}
        <button
          type="button"
          className="iris-kvm-pip-btn"
          aria-label="Close Jobs Desktop"
          data-iris-tooltip="Close"
          onClick={props.onClose}
        >
          <X size={14} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
}

export function KvmDialog({
  open,
  restoreNonce,
  kvmEmbedUrl,
  onClose,
}: {
  readonly open: boolean;
  readonly restoreNonce?: number;
  readonly kvmEmbedUrl: string | null;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const isCompact = useIsCompactViewport();
  const frameHostRef = useRef<HTMLDivElement>(null);
  const dragCleanupRef = useRef<(() => void) | null>(null);
  const savedCompactRef = useRef<PipBounds | null>(null);
  const currentNonce = restoreNonce ?? 0;
  const [bounds, setBounds] = useState<PipBounds>(() => loadSavedPipBounds());
  const latestBoundsRef = useRef(bounds);
  const [minimizedAtNonce, setMinimizedAtNonce] = useState<number | null>(null);
  const minimized = minimizedAtNonce === currentNonce;
  const [expanded, setExpanded] = useState(false);
  const [interacting, setInteracting] = useState(false);
  const [reloadNonce, setReloadNonce] = useState(0);

  useEffect(() => {
    const onResize = () => {
      setBounds((prev) => {
        const next = clampPipBounds(prev);
        latestBoundsRef.current = next;
        return next;
      });
    };
    globalThis.addEventListener("resize", onResize);
    return () => {
      globalThis.removeEventListener("resize", onResize);
      dragCleanupRef.current?.();
      dragCleanupRef.current = null;
    };
  }, []);

  const loadState = useKvmIframeMount(
    frameHostRef,
    open && !isCompact,
    kvmEmbedUrl,
    reloadNonce,
  );
  if (!open || kvmEmbedUrl === null) return null;
  if (isCompact) {
    return (
      <MobileKvmDialog
        open={open}
        kvmEmbedUrl={kvmEmbedUrl}
        onClose={onClose}
      />
    );
  }

  const handleReload = () => {
    setReloadNonce((prev) => prev + 1);
  };
  const beginDrag = (
    session: KvmDragSession,
    captureTarget: HTMLElement,
    pointerId: number,
  ) => {
    dragCleanupRef.current?.();
    dragCleanupRef.current = attachKvmPointerDrag({
      session,
      captureTarget,
      pointerId,
      onBounds: (next) => {
        latestBoundsRef.current = next;
        setBounds(next);
      },
      onEnd: () => {
        dragCleanupRef.current = null;
        setInteracting(false);
        persistPipBounds(latestBoundsRef.current);
      },
    });
    setExpanded(false);
    setInteracting(true);
  };

  const startMove = (event: React.PointerEvent<HTMLElement>) => {
    if (
      event.button !== 0 ||
      (event.target instanceof Element &&
        event.target.closest("button, a") !== null)
    )
      return;
    event.preventDefault();
    beginDrag(
      {
        kind: "move",
        startX: event.clientX,
        startY: event.clientY,
        origin: bounds,
      },
      event.currentTarget,
      event.pointerId,
    );
  };

  const startResize =
    (edge: KvmResizeEdge) => (event: React.PointerEvent<HTMLDivElement>) => {
      if (event.button !== 0) return;
      event.preventDefault();
      event.stopPropagation();
      beginDrag(
        {
          kind: "resize",
          edge,
          startX: event.clientX,
          startY: event.clientY,
          origin: bounds,
        },
        event.currentTarget,
        event.pointerId,
      );
    };

  const toggleExpand = () => {
    setMinimizedAtNonce(null);
    if (expanded) {
      setExpanded(false);
      const next = clampPipBounds(
        savedCompactRef.current ?? defaultPipBounds(),
      );
      latestBoundsRef.current = next;
      setBounds(next);
      persistPipBounds(next);
    } else {
      savedCompactRef.current = bounds;
      setExpanded(true);
      const next = expandedPipBounds();
      latestBoundsRef.current = next;
      setBounds(next);
    }
  };

  const style: React.CSSProperties = minimized
    ? {
        right: `${String(KVM_PIP_MARGIN_PX)}px`,
        bottom: `${String(KVM_PIP_MARGIN_PX)}px`,
      }
    : {
        left: `${String(bounds.x)}px`,
        top: `${String(bounds.y)}px`,
        width: `${String(bounds.width)}px`,
        height: `${String(bounds.height)}px`,
      };

  return (
    <section
      className="iris-kvm-pip"
      data-minimized={minimized ? "true" : "false"}
      data-interacting={interacting ? "true" : "false"}
      style={style}
      role="region"
      aria-labelledby={titleId}
    >
      <KvmPipHeader
        titleId={titleId}
        kvmEmbedUrl={kvmEmbedUrl}
        minimized={minimized}
        expanded={expanded}
        onStartMove={startMove}
        onToggleMinimize={() => {
          setMinimizedAtNonce((prev) =>
            prev === currentNonce ? null : currentNonce,
          );
        }}
        onToggleExpand={toggleExpand}
        onReload={handleReload}
        onClose={() => {
          setMinimizedAtNonce(null);
          setExpanded(false);
          onClose();
        }}
      />
      <div
        className="iris-kvm-body"
        style={minimized ? { display: "none" } : undefined}
      >
        <div ref={frameHostRef} className="iris-kvm-frame-host" />
        <KvmStreamOverlay loadState={loadState} onRetry={handleReload} />
        {interacting ? (
          <div className="iris-kvm-drag-shield" aria-hidden="true" />
        ) : null}
      </div>
      {minimized
        ? null
        : KVM_RESIZE_EDGES.map(({ edge, className, title }) => (
            <div
              key={edge}
              className={className}
              data-iris-tooltip={title}
              onPointerDown={startResize(edge)}
            />
          ))}
    </section>
  );
}
