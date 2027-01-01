import { useCallback, useRef, useState } from "react";
import {
  clampSidebarWidth,
  resolveSidebarResizeKey,
  SIDEBAR_WIDTH_MAX,
  SIDEBAR_WIDTH_MIN,
} from "#src/features/shell/sidebar/use-shell-modal-state.ts";
import { useLatestRef } from "#src/sync/use-latest-ref.ts";

export type SidebarResizeProps = {
  readonly sidebarWidth: number;
  readonly onResizeSidebarWidth: (width: number, persist: boolean) => void;
  readonly onResetSidebarWidth: () => void;
  readonly onResizeStateChange: (resizing: boolean) => void;
};

export function SidebarResizeHandle({
  sidebarWidth,
  onResizeSidebarWidth,
  onResetSidebarWidth,
  onResizeStateChange,
}: SidebarResizeProps) {
  const [dragging, setDragging] = useState(false);
  const dragRef = useRef<{
    readonly startX: number;
    readonly startWidth: number;
    currentWidth: number;
  } | null>(null);
  const stateChangeRef = useLatestRef(onResizeStateChange);

  const handleRef = useCallback(
    (el: HTMLDivElement | null) => {
      if (el === null) return;
      return () => {
        if (dragRef.current !== null) {
          dragRef.current = null;
          stateChangeRef.current(false);
        }
      };
    },
    [stateChangeRef],
  );

  const finishDrag = () => {
    const drag = dragRef.current;
    if (drag === null) return;
    dragRef.current = null;
    onResizeSidebarWidth(drag.currentWidth, true);
    setDragging(false);
    onResizeStateChange(false);
  };

  return (
    <div
      ref={handleRef}
      role="separator"
      aria-orientation="vertical"
      aria-label="Resize sidebar. Drag or use Left and Right arrow keys. Double-click to reset."
      aria-valuemin={SIDEBAR_WIDTH_MIN}
      aria-valuemax={SIDEBAR_WIDTH_MAX}
      aria-valuenow={sidebarWidth}
      tabIndex={0}
      className="iris-sidebar-resize-handle"
      data-dragging={dragging ? "true" : "false"}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        dragRef.current = {
          startX: e.clientX,
          startWidth: sidebarWidth,
          currentWidth: sidebarWidth,
        };
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragging(true);
        onResizeStateChange(true);
      }}
      onPointerMove={(e) => {
        const drag = dragRef.current;
        if (drag === null || !e.currentTarget.hasPointerCapture(e.pointerId))
          return;
        drag.currentWidth = clampSidebarWidth(
          drag.startWidth + (e.clientX - drag.startX),
        );
        onResizeSidebarWidth(drag.currentWidth, false);
      }}
      onPointerUp={(e) => {
        if (e.currentTarget.hasPointerCapture(e.pointerId))
          e.currentTarget.releasePointerCapture(e.pointerId);
        finishDrag();
      }}
      onLostPointerCapture={finishDrag}
      onDoubleClick={onResetSidebarWidth}
      onKeyDown={(e) => {
        const target = resolveSidebarResizeKey(e.key, sidebarWidth, e.shiftKey);
        if (target === null) return;
        e.preventDefault();
        if (target === "reset") onResetSidebarWidth();
        else onResizeSidebarWidth(target, true);
      }}
    />
  );
}
