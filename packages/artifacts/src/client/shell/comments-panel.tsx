import { Chip } from "@shepherdjerred/console-ui";
import { MessageCircleIcon, PanelRightCloseIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { usePending, useWaiters } from "#client/data/queries.ts";
import { waitingLine } from "#client/lib/delivery.ts";
import { useShortcuts } from "./shortcuts.ts";
import {
  PANEL_MAX_WIDTH,
  PANEL_MIN_WIDTH,
  type PanelState,
} from "./panel-state.ts";

const KEYBOARD_RESIZE_STEP = 24;

function PanelResizeHandle({
  width,
  setWidth,
  resetWidth,
}: {
  readonly width: number;
  readonly setWidth: (width: number) => void;
  readonly resetWidth: () => void;
}): React.JSX.Element {
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) return;
    document.documentElement.dataset["arResizing"] = "true";
    return () => {
      delete document.documentElement.dataset["arResizing"];
    };
  }, [dragging]);

  function onResizePointerDown(
    event: React.PointerEvent<HTMLDivElement>,
  ): void {
    event.preventDefault();
    const target = event.currentTarget;
    target.setPointerCapture(event.pointerId);
    setDragging(true);
    const startX = event.clientX;
    const startWidth = width;
    const onMove = (moveEvent: PointerEvent): void => {
      setWidth(startWidth + (startX - moveEvent.clientX));
    };
    const onEnd = (): void => {
      setDragging(false);
      target.removeEventListener("pointermove", onMove);
      target.removeEventListener("pointerup", onEnd);
      target.removeEventListener("pointercancel", onEnd);
    };
    target.addEventListener("pointermove", onMove);
    target.addEventListener("pointerup", onEnd);
    target.addEventListener("pointercancel", onEnd);
  }

  return (
    <div
      className="ar-panel-resize"
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize comments panel"
      aria-valuenow={width}
      aria-valuemin={PANEL_MIN_WIDTH}
      aria-valuemax={PANEL_MAX_WIDTH}
      tabIndex={0}
      data-dragging={dragging}
      data-testid="panel-resize-handle"
      title="Drag to resize · Double-click to reset"
      onPointerDown={onResizePointerDown}
      onDoubleClick={resetWidth}
      onKeyDown={(event) => {
        switch (event.key) {
          case "ArrowLeft":
            event.preventDefault();
            setWidth(width + KEYBOARD_RESIZE_STEP);
            break;
          case "ArrowRight":
            event.preventDefault();
            setWidth(width - KEYBOARD_RESIZE_STEP);
            break;
          case "Home":
            event.preventDefault();
            resetWidth();
            break;
          default:
            break;
        }
      }}
    />
  );
}

function PanelStatusBadge({
  waiting,
  queued,
  waitingStatus,
}: {
  readonly waiting: boolean;
  readonly queued: number;
  readonly waitingStatus: string;
}): React.JSX.Element {
  if (waiting) {
    return (
      <span
        className="ar-panel-waiting-badge"
        role="status"
        data-testid="waiting"
        data-waiting="true"
      >
        <span className="ar-dot ar-panel-dot" aria-hidden="true" />
        <span>{waitingStatus}</span>
      </span>
    );
  }
  if (queued > 0) {
    return (
      <span
        className="ar-panel-waiting-badge"
        role="status"
        data-testid="waiting"
        data-waiting="false"
      >
        <Chip severity="warning">{waitingStatus}</Chip>
      </span>
    );
  }
  return (
    <span
      className="ar-panel-status-quiet"
      role="status"
      data-testid="waiting"
      data-waiting="false"
    >
      {waitingStatus}
    </span>
  );
}

function usePanelWaiting(
  scope: { readonly board: string } | { readonly artifactId: string },
) {
  const waiters = useWaiters(scope);
  const pending = usePending(
    "board" in scope
      ? { type: "board", board: scope.board }
      : { type: "artifact", artifactId: scope.artifactId },
  );
  const waiterList = waiters.data?.waiters ?? [];
  const waiting = waiterList.length > 0;
  const queued =
    (pending.data?.deliverable ?? 0) + (pending.data?.settling ?? 0);
  const waitingStatus = waitingLine(waiterList, queued);
  return { waiting, queued, waitingStatus };
}

function CollapsedPanelPill({
  toggleRef,
  id,
  openCount,
  waiting,
  toggle,
}: {
  readonly toggleRef: React.RefObject<HTMLButtonElement | null>;
  readonly id: string;
  readonly openCount: number;
  readonly waiting: boolean;
  readonly toggle: () => void;
}): React.JSX.Element {
  const summary = `${String(openCount)} open${waiting ? ", an agent is waiting" : ""}`;
  return (
    <button
      ref={toggleRef}
      type="button"
      className="ar-panel-pill"
      aria-expanded={false}
      aria-controls={id}
      aria-keyshortcuts="Shift+C"
      title="Show comments (Shift+C)"
      data-testid="panel-toggle"
      onClick={toggle}
    >
      <MessageCircleIcon aria-hidden="true" size={18} strokeWidth={1.75} />
      <span className="ar-panel-count">{openCount}</span>
      {waiting ? (
        <span className="ar-dot ar-panel-dot" aria-hidden="true" />
      ) : null}
      <span className="ui-sr-only">Show comments, {summary}</span>
    </button>
  );
}

/**
 * Comments panel: flush hairline-docked on Focused view (removing the gap
 * between the document scrollbar and a floating box), floating card on the
 * infinite Canvas, and a bottom sheet on narrow screens. Dragging the left
 * edge resizes it smoothly between 280px and 640px (double-click resets).
 * Shift+C toggles it.
 */
export function CommentsPanel({
  state,
  variant = "floating",
  scope,
  openCount,
  header,
  footer,
  children,
}: {
  readonly state: PanelState;
  readonly variant?: "docked" | "floating";
  readonly scope: { readonly board: string } | { readonly artifactId: string };
  readonly openCount: number;
  readonly header?: React.ReactNode;
  readonly footer?: React.ReactNode;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const id = useId();
  const { waiting, queued, waitingStatus } = usePanelWaiting(scope);

  const cardRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const moved = useRef(false);
  const { collapsed, toggle, width, setWidth, resetWidth } = state;

  useShortcuts([{ key: "c", shift: true, run: toggle }]);

  // After the first render, a change of state moves focus with it.
  useEffect(() => {
    if (!moved.current) {
      moved.current = true;
      return;
    }
    if (collapsed) toggleRef.current?.focus();
    else cardRef.current?.focus();
  }, [collapsed]);

  useEffect(() => {
    cardRef.current?.style.setProperty(
      "--ar-panel-width",
      `${String(width)}px`,
    );
  }, [width, collapsed]);

  if (collapsed)
    return (
      <CollapsedPanelPill
        toggleRef={toggleRef}
        id={id}
        openCount={openCount}
        waiting={waiting}
        toggle={toggle}
      />
    );

  return (
    <section
      ref={cardRef}
      id={id}
      className="ar-panel"
      data-variant={variant}
      aria-label="Comments"
      tabIndex={-1}
      data-testid="comments-panel"
    >
      <PanelResizeHandle
        width={width}
        setWidth={setWidth}
        resetWidth={resetWidth}
      />
      <header className="ar-panel-head">
        <h2>Comments</h2>
        <PanelStatusBadge
          waiting={waiting}
          queued={queued}
          waitingStatus={waitingStatus}
        />
        <span className="ar-grow" />
        <button
          ref={toggleRef}
          type="button"
          className="ui-icon-btn"
          aria-expanded
          aria-controls={id}
          aria-keyshortcuts="Shift+C"
          aria-label="Hide comments"
          title="Hide comments (Shift+C)"
          data-testid="panel-toggle"
          onClick={toggle}
        >
          <PanelRightCloseIcon aria-hidden="true" />
        </button>
      </header>
      {header === undefined || header === null ? null : (
        <div className="ar-panel-header-extra">{header}</div>
      )}
      <div className="ar-panel-body">{children}</div>
      {footer === undefined || footer === null ? null : (
        <div className="ar-panel-footer">{footer}</div>
      )}
    </section>
  );
}
