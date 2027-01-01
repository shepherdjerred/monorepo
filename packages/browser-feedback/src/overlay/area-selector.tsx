import { useCallback, useState } from "react";
import type { Rect } from "#domain/schemas.ts";

type AreaSelectorProps = {
  readonly onProbeElement: (clientX: number, clientY: number) => Rect | null;
  readonly onSelect: (rect: Rect) => void;
  readonly onCancel: () => void;
};

type DragState = {
  readonly startX: number;
  readonly startY: number;
  readonly currentX: number;
  readonly currentY: number;
};

function rectFromDrag(drag: DragState): Rect {
  const x = Math.min(drag.startX, drag.currentX);
  const y = Math.min(drag.startY, drag.currentY);
  return {
    x,
    y,
    width: Math.abs(drag.currentX - drag.startX),
    height: Math.abs(drag.currentY - drag.startY),
  };
}

export function AreaSelector({
  onProbeElement,
  onSelect,
  onCancel,
}: AreaSelectorProps): React.JSX.Element {
  const [drag, setDrag] = useState<DragState | null>(null);
  const [snapRect, setSnapRect] = useState<Rect | null>(null);
  const [altHeld, setAltHeld] = useState(false);

  const attachKeyListeners = useCallback(
    (node: HTMLDivElement | null) => {
      if (node === null) return;
      const onKeyDown = (event: KeyboardEvent) => {
        if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        } else if (event.key === "Alt") {
          setAltHeld(true);
        }
      };
      const onKeyUp = (event: KeyboardEvent) => {
        if (event.key === "Alt") {
          setAltHeld(false);
          setSnapRect(null);
        }
      };
      globalThis.addEventListener("keydown", onKeyDown, true);
      globalThis.addEventListener("keyup", onKeyUp, true);
      return () => {
        globalThis.removeEventListener("keydown", onKeyDown, true);
        globalThis.removeEventListener("keyup", onKeyUp, true);
      };
    },
    [onCancel],
  );

  const activeRect = drag === null ? snapRect : rectFromDrag(drag);

  return (
    <div
      ref={attachKeyListeners}
      className="bf-area-backdrop"
      role="application"
      aria-label="Select screenshot region"
      onPointerDown={(event) => {
        if (event.button !== 0) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        setDrag({
          startX: event.clientX,
          startY: event.clientY,
          currentX: event.clientX,
          currentY: event.clientY,
        });
      }}
      onPointerMove={(event) => {
        if (drag !== null) {
          setDrag({
            ...drag,
            currentX: event.clientX,
            currentY: event.clientY,
          });
          return;
        }
        if (altHeld || event.altKey) {
          setSnapRect(onProbeElement(event.clientX, event.clientY));
        }
      }}
      onPointerUp={(event) => {
        if (drag === null) return;
        const rect = rectFromDrag(drag);
        setDrag(null);
        if (rect.width >= 10 && rect.height >= 10) {
          onSelect(rect);
          return;
        }
        const snapped = onProbeElement(event.clientX, event.clientY);
        if (snapped !== null) {
          onSelect(snapped);
        }
      }}
    >
      <div
        className="bf-area-hud"
        onPointerDown={(event) => {
          event.stopPropagation();
        }}
      >
        <span>
          Drag to select area · Click or hold <kbd>Alt</kbd> to snap element ·{" "}
          <kbd>Esc</kbd> to cancel
        </span>
        <button type="button" className="bf-btn" onClick={onCancel}>
          Cancel
        </button>
      </div>

      {activeRect !== null && activeRect.width > 0 && activeRect.height > 0 && (
        <>
          <div
            className="bf-area-box"
            style={{
              left: `${String(activeRect.x)}px`,
              top: `${String(activeRect.y)}px`,
              width: `${String(activeRect.width)}px`,
              height: `${String(activeRect.height)}px`,
            }}
          />
          <div
            className="bf-area-dim"
            style={{
              left: `${String(activeRect.x)}px`,
              top: `${String(Math.max(8, activeRect.y - 26))}px`,
            }}
          >
            {Math.round(activeRect.width)} × {Math.round(activeRect.height)}
          </div>
        </>
      )}
    </div>
  );
}
