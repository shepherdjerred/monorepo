import { Button, State } from "@shepherdjerred/console-ui";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  contains,
  denormalizeInRect,
  normalizeInRect,
  zoomViewAt,
  type ZoomView,
} from "#client/lib/geometry.ts";
import {
  contentFileUrl,
  type AnchorAdapter,
  type ViewerProps,
} from "./types.ts";
import { useAdapterRegistration } from "./use-adapter-registration.ts";

const MIN_ZOOM = 1;
const MAX_ZOOM = 8;
const HOME: ZoomView = { scale: 1, x: 0, y: 0 };

/**
 * Zoom around a client point: the point under the cursor stays under it.
 * `origin` is the image box's center before any transform.
 */
export function zoomAt(
  view: ZoomView,
  factor: number,
  cursor: { x: number; y: number },
  origin: { x: number; y: number },
): ZoomView {
  return zoomViewAt(view, {
    factor,
    cursor,
    origin,
    minScale: MIN_ZOOM,
    maxScale: MAX_ZOOM,
    snapHomeAtMin: true,
  });
}

export function ImageViewer({
  artifact,
  version,
  mode,
  adapterRef,
  onViewChange,
}: ViewerProps): React.JSX.Element {
  const imageRef = useRef<HTMLImageElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<ZoomView>(HOME);
  const viewRef = useRef(view);
  viewRef.current = view;
  const src = contentFileUrl(version, version.entryPath);

  const adapter = useMemo<AnchorAdapter>(
    () => ({
      toAnchor(point) {
        const image = imageRef.current;
        if (image === null) return null;
        const rect = image.getBoundingClientRect();
        if (!contains(rect, point)) return null;
        const unit = normalizeInRect(rect, point);
        return unit === null ? null : { type: "frame", x: unit.x, y: unit.y };
      },
      toClient(anchor) {
        const image = imageRef.current;
        return image === null || anchor.type !== "frame"
          ? null
          : denormalizeInRect(image.getBoundingClientRect(), anchor);
      },
    }),
    [],
  );

  useAdapterRegistration(adapterRef, adapter, onViewChange);

  useEffect(() => {
    onViewChange();
  }, [view, onViewChange]);

  useEffect(() => {
    const box = boxRef.current;
    if (box === null || mode !== "focus") return;
    // Non-passive: the wheel zooms the image instead of scrolling the page.
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = box.getBoundingClientRect();
      setView((current) =>
        zoomAt(
          current,
          Math.exp(-event.deltaY * 0.002),
          { x: event.clientX, y: event.clientY },
          { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 },
        ),
      );
    };
    box.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      box.removeEventListener("wheel", onWheel);
    };
  }, [mode]);

  if (src === null)
    return <State kind="empty">This version’s files were deleted.</State>;

  function pan(event: React.PointerEvent<HTMLDivElement>): void {
    if (viewRef.current.scale === 1 || event.buttons !== 1) return;
    const movement = { x: event.movementX, y: event.movementY };
    setView((current) => ({
      scale: current.scale,
      x: current.x + movement.x,
      y: current.y + movement.y,
    }));
  }

  return (
    <div
      className="ar-image"
      ref={boxRef}
      data-zoomed={view.scale > 1}
      onPointerMove={pan}
      onDoubleClick={() => {
        setView(HOME);
      }}
    >
      <img
        ref={imageRef}
        src={src}
        alt={artifact.title}
        draggable={false}
        style={{
          transform: `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.scale)})`,
        }}
        onLoad={onViewChange}
      />
      {mode === "focus" ? (
        <div className="ar-zoom-controls" role="group" aria-label="Zoom">
          <Button
            aria-label="Zoom in"
            onClick={() => {
              const rect = boxRef.current?.getBoundingClientRect();
              if (rect === undefined) return;
              const center = {
                x: rect.left + rect.width / 2,
                y: rect.top + rect.height / 2,
              };
              setView((current) => zoomAt(current, 1.5, center, center));
            }}
          >
            +
          </Button>
          <Button
            aria-label="Zoom out"
            onClick={() => {
              const rect = boxRef.current?.getBoundingClientRect();
              if (rect === undefined) return;
              const center = {
                x: rect.left + rect.width / 2,
                y: rect.top + rect.height / 2,
              };
              setView((current) => zoomAt(current, 1 / 1.5, center, center));
            }}
          >
            −
          </Button>
          <Button
            onClick={() => {
              setView(HOME);
            }}
          >
            Fit
          </Button>
        </div>
      ) : null}
    </div>
  );
}
