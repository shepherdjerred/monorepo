import { MinusIcon, PlusIcon, RotateCcwIcon, XIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import { zoomViewAt, type ZoomView } from "#client/lib/geometry.ts";

export type LightboxContent =
  | { readonly kind: "svg"; readonly html: string; readonly title: string }
  | {
      readonly kind: "image";
      readonly src: string;
      readonly alt: string;
      readonly title: string;
    };

export type DiagramLightboxProps = {
  readonly content: LightboxContent | null;
  readonly onClose: () => void;
};

const LIGHTBOX_BOUNDS = { minScale: 0.5, maxScale: 12 } as const;
const INITIAL_VIEW: ZoomView = { scale: 1, x: 0, y: 0 };

/**
 * Safely parses SVG HTML using the HTML parser (so Mermaid `<foreignObject>`
 * HTML5 `<br>` tags parse without XML errors) and strips any active script
 * elements or inline event-handler attributes.
 */
export function parseSafeSvg(svgMarkup: string): SVGSVGElement | null {
  const parsed = new DOMParser().parseFromString(svgMarkup, "text/html");
  const svg = parsed.body.querySelector("svg");
  if (svg === null || svg.childElementCount === 0) return null;
  for (const script of svg.querySelectorAll("script")) {
    script.remove();
  }
  for (const el of svg.querySelectorAll("*")) {
    const removable: string[] = [];
    for (const attr of el.attributes) {
      if (attr.name.toLowerCase().startsWith("on")) {
        removable.push(attr.name);
      }
    }
    for (const name of removable) {
      el.removeAttribute(name);
    }
  }
  return svg;
}

function isOutsideRect(
  rect: DOMRect,
  clientX: number,
  clientY: number,
): boolean {
  return (
    clientX < rect.left ||
    clientX > rect.right ||
    clientY < rect.top ||
    clientY > rect.bottom
  );
}

function LightboxToolbar({
  titleId,
  title,
  scale,
  onZoomIn,
  onZoomOut,
  onReset,
}: {
  readonly titleId: string;
  readonly title: string;
  readonly scale: number;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onReset: () => void;
}): React.JSX.Element {
  return (
    <div className="ar-lightbox-bar">
      <h2 id={titleId} className="ar-lightbox-title">
        {title}
      </h2>
      <div className="ar-lightbox-controls" role="group" aria-label="Zoom">
        <button
          type="button"
          className="ar-md-tool-btn"
          aria-label="Zoom out"
          title="Zoom out (-)"
          onClick={onZoomOut}
        >
          <MinusIcon aria-hidden="true" size={14} />
        </button>
        <span
          className="ar-lightbox-readout"
          data-testid="lightbox-zoom-readout"
        >
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          className="ar-md-tool-btn"
          aria-label="Zoom in"
          title="Zoom in (+)"
          onClick={onZoomIn}
        >
          <PlusIcon aria-hidden="true" size={14} />
        </button>
        <button
          type="button"
          className="ar-md-tool-btn"
          title="Reset zoom (0)"
          onClick={onReset}
        >
          <RotateCcwIcon aria-hidden="true" size={13} />
          <span>Fit</span>
        </button>
        <form method="dialog" className="ar-lightbox-close-form">
          <button
            type="submit"
            className="ar-md-tool-btn"
            aria-label="Close lightbox"
          >
            <XIcon aria-hidden="true" size={14} />
            <span>Close</span>
          </button>
        </form>
      </div>
    </div>
  );
}

function useLightboxBackdropDismiss(
  dialogRef: React.RefObject<HTMLDialogElement | null>,
) {
  const backdropDownRef = useRef(false);

  function onPointerDown(event: React.PointerEvent<HTMLDialogElement>): void {
    if ("closedBy" in HTMLDialogElement.prototype) return;
    const dialog = dialogRef.current;
    if (dialog === null || event.target !== dialog) {
      backdropDownRef.current = false;
      return;
    }
    backdropDownRef.current = isOutsideRect(
      dialog.getBoundingClientRect(),
      event.clientX,
      event.clientY,
    );
  }

  function onPointerUp(event: React.PointerEvent<HTMLDialogElement>): void {
    if ("closedBy" in HTMLDialogElement.prototype || !backdropDownRef.current) {
      backdropDownRef.current = false;
      return;
    }
    backdropDownRef.current = false;
    const dialog = dialogRef.current;
    if (
      dialog !== null &&
      isOutsideRect(
        dialog.getBoundingClientRect(),
        event.clientX,
        event.clientY,
      )
    ) {
      dialog.close();
    }
  }

  return { onPointerDown, onPointerUp };
}

/**
 * Native `<dialog>` zoom/pan lightbox for inline Mermaid diagrams and inline
 * Markdown images. Uses `closedby="any"` with a pointer-bounds fallback for
 * browsers without `closedBy` support, scroll-locked backdrop, cursor-centered
 * wheel zoom, pointer-drag pan, and keyboard shortcuts (`+`, `-`, `0`, `Esc`).
 */
export function DiagramLightbox({
  content,
  onClose,
}: DiagramLightboxProps): React.JSX.Element {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const stageRef = useRef<HTMLDivElement>(null);
  const svgHostRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<ZoomView>(INITIAL_VIEW);
  const backdrop = useLightboxBackdropDismiss(dialogRef);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (dialog === null) return;
    dialog.setAttribute("closedby", "any");
    if (content === null) {
      if (dialog.open) dialog.close();
    } else if (!dialog.open) {
      dialog.showModal();
    }
  }, [content]);

  useEffect(() => {
    const host = svgHostRef.current;
    if (host === null || content?.kind !== "svg") return;
    const svg = parseSafeSvg(content.html);
    if (svg === null) host.textContent = "";
    else host.replaceChildren(document.importNode(svg, true));
  }, [content]);

  useEffect(() => {
    const stage = stageRef.current;
    if (stage === null || content === null) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      setView((current) =>
        zoomViewAt(current, {
          factor: Math.exp(-event.deltaY * 0.002),
          cursor: { x: event.clientX, y: event.clientY },
          origin: {
            x: rect.left + rect.width / 2,
            y: rect.top + rect.height / 2,
          },
          ...LIGHTBOX_BOUNDS,
        }),
      );
    };
    stage.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      stage.removeEventListener("wheel", onWheel);
    };
  }, [content]);

  function stepZoom(factor: number): void {
    const rect = stageRef.current?.getBoundingClientRect();
    const center =
      rect === undefined
        ? { x: 0, y: 0 }
        : { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
    setView((current) =>
      zoomViewAt(current, {
        factor,
        cursor: center,
        origin: center,
        ...LIGHTBOX_BOUNDS,
      }),
    );
  }

  function handleDialogKeyDown(
    event: React.KeyboardEvent<HTMLDialogElement>,
  ): void {
    switch (event.key) {
      case "+":
      case "=":
        event.preventDefault();
        stepZoom(1.3);
        break;
      case "-":
        event.preventDefault();
        stepZoom(1 / 1.3);
        break;
      case "0":
        event.preventDefault();
        setView(INITIAL_VIEW);
        break;
      default:
        break;
    }
  }

  function handlePan(event: React.PointerEvent<HTMLDivElement>): void {
    if (event.buttons !== 1) return;
    const dx = event.movementX;
    const dy = event.movementY;
    setView((current) => ({
      scale: current.scale,
      x: current.x + dx,
      y: current.y + dy,
    }));
  }

  return (
    <dialog
      ref={dialogRef}
      className="ar-lightbox"
      data-testid="diagram-lightbox"
      aria-labelledby={titleId}
      onClose={() => {
        setView(INITIAL_VIEW);
        onClose();
      }}
      onKeyDown={handleDialogKeyDown}
      onPointerDown={backdrop.onPointerDown}
      onPointerUp={backdrop.onPointerUp}
    >
      {content === null ? null : (
        <>
          <LightboxToolbar
            titleId={titleId}
            title={content.title}
            scale={view.scale}
            onZoomIn={() => {
              stepZoom(1.3);
            }}
            onZoomOut={() => {
              stepZoom(1 / 1.3);
            }}
            onReset={() => {
              setView(INITIAL_VIEW);
            }}
          />
          <div
            ref={stageRef}
            className="ar-lightbox-stage"
            onPointerMove={handlePan}
            onDoubleClick={() => {
              setView(INITIAL_VIEW);
            }}
          >
            <div
              className="ar-lightbox-canvas"
              style={{
                transform: `translate(${String(view.x)}px, ${String(view.y)}px) scale(${String(view.scale)})`,
              }}
            >
              {content.kind === "svg" ? (
                <div ref={svgHostRef} className="ar-lightbox-svg" />
              ) : (
                <img
                  src={content.src}
                  alt={content.alt}
                  draggable={false}
                  className="ar-lightbox-img"
                />
              )}
            </div>
          </div>
        </>
      )}
    </dialog>
  );
}
