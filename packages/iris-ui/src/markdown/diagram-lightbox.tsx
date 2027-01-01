import { Minus, Plus, RotateCcw, X } from "lucide-react";
import {
  useCallback,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from "react";
import {
  handleDialogBackdropClick,
  LIGHT_DISMISS_ATTRS,
} from "#src/markdown/dialog-utils.ts";
import {
  extractSvgIntrinsicSize,
  sanitizeDiagramSvg,
} from "#src/markdown/mermaid-theme.ts";

export type DiagramLightboxPayload =
  | { readonly kind: "svg"; readonly markup: string; readonly title: string }
  | {
      readonly kind: "image";
      readonly src: string;
      readonly alt: string;
      readonly title: string;
    };

type PanZoomState = {
  readonly scale: number;
  readonly tx: number;
  readonly ty: number;
};

type BaseSize = {
  readonly width: number;
  readonly height: number;
};

const MIN_SCALE = 0.5;
const MAX_SCALE = 12;
const INITIAL_PAN_ZOOM: PanZoomState = { scale: 1, tx: 0, ty: 0 };
const DEFAULT_BASE_SIZE: BaseSize = { width: 720, height: 420 };

function computeCursorZoom(input: {
  readonly current: PanZoomState;
  readonly factor: number;
  readonly cursorX: number;
  readonly cursorY: number;
  readonly centerX: number;
  readonly centerY: number;
}): PanZoomState {
  const { current, factor, cursorX, cursorY, centerX, centerY } = input;
  const nextScale = Math.min(
    MAX_SCALE,
    Math.max(MIN_SCALE, current.scale * factor),
  );
  const ratio = nextScale / current.scale;
  const relX = cursorX - centerX;
  const relY = cursorY - centerY;
  return {
    scale: nextScale,
    tx: relX - (relX - current.tx) * ratio,
    ty: relY - (relY - current.ty) * ratio,
  };
}

function fitIntrinsicIntoStage(
  intrinsic: BaseSize,
  stageW: number,
  stageH: number,
): BaseSize {
  const maxW = Math.max(240, stageW * 0.84);
  const maxH = Math.max(180, stageH * 0.8);
  const ratio = Math.min(maxW / intrinsic.width, maxH / intrinsic.height, 2.2);
  return {
    width: Math.max(120, Math.round(intrinsic.width * ratio)),
    height: Math.max(80, Math.round(intrinsic.height * ratio)),
  };
}

function ensureDialogModalOpen(dialog: HTMLDialogElement | null): void {
  if (
    dialog !== null &&
    !dialog.open &&
    typeof dialog.showModal === "function"
  ) {
    dialog.showModal();
  }
}

function mountFittedDiagramSvg(
  host: HTMLDivElement,
  markup: string,
): BaseSize | null {
  ensureDialogModalOpen(host.closest("dialog"));
  const svg = sanitizeDiagramSvg(markup);
  if (svg === null) {
    host.textContent = "";
    return null;
  }
  const imported = document.importNode(svg, true);
  const intrinsic = extractSvgIntrinsicSize(imported);
  const stageRect = host
    .closest(".iris-diagram-lightbox-stage")
    ?.getBoundingClientRect();
  const stageW =
    stageRect !== undefined && stageRect.width > 0 ? stageRect.width : 980;
  const stageH =
    stageRect !== undefined && stageRect.height > 0 ? stageRect.height : 640;
  const fitted = fitIntrinsicIntoStage(intrinsic, stageW, stageH);
  imported.style.width = "100%";
  imported.style.height = "100%";
  imported.style.maxWidth = "none";
  imported.style.maxHeight = "none";
  imported.style.display = "block";
  host.replaceChildren(imported);
  return fitted;
}

function LightboxHeaderBar({
  titleId,
  title,
  scale,
  onZoomOut,
  onZoomIn,
  onReset,
}: {
  readonly titleId: string;
  readonly title: string;
  readonly scale: number;
  readonly onZoomOut: () => void;
  readonly onZoomIn: () => void;
  readonly onReset: () => void;
}): ReactNode {
  return (
    <header className="iris-diagram-lightbox-bar">
      <h2 id={titleId} className="iris-diagram-lightbox-title">
        {title}
      </h2>
      <div
        className="iris-diagram-lightbox-controls"
        role="group"
        aria-label="Zoom controls"
      >
        <button
          type="button"
          className="iris-icon-btn"
          aria-label="Zoom out"
          data-iris-tooltip="Zoom out (-)"
          onClick={onZoomOut}
        >
          <Minus size={14} aria-hidden="true" />
        </button>
        <span className="iris-diagram-lightbox-pct">
          {Math.round(scale * 100)}%
        </span>
        <button
          type="button"
          className="iris-icon-btn"
          aria-label="Zoom in"
          data-iris-tooltip="Zoom in (+)"
          onClick={onZoomIn}
        >
          <Plus size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="iris-table-action-btn"
          aria-label="Reset zoom"
          data-iris-tooltip="Reset view (0)"
          onClick={onReset}
        >
          <RotateCcw size={13} aria-hidden="true" />
          <span>Fit</span>
        </button>
        <form method="dialog" className="iris-lightbox-close-form">
          <button
            type="submit"
            className="iris-table-action-btn"
            aria-label="Close diagram lightbox"
          >
            <X size={14} aria-hidden="true" />
            <span>Close</span>
          </button>
        </form>
      </div>
    </header>
  );
}

function DiagramLightboxDialog({
  payload,
  onClose,
}: {
  readonly payload: DiagramLightboxPayload;
  readonly onClose: () => void;
}): ReactNode {
  const titleId = useId();
  const stageRef = useRef<HTMLDivElement>(null);
  const [view, setView] = useState<PanZoomState>(INITIAL_PAN_ZOOM);
  const [baseSize, setBaseSize] = useState<BaseSize>(DEFAULT_BASE_SIZE);
  const svgMarkup = payload.kind === "svg" ? payload.markup : null;

  const attachDialog = useCallback((dialog: HTMLDialogElement | null) => {
    if (dialog === null) return;
    ensureDialogModalOpen(dialog);
    return () => {
      if (dialog.open && typeof dialog.close === "function") {
        dialog.close();
      }
    };
  }, []);

  const attachStage = useCallback((stage: HTMLDivElement | null) => {
    stageRef.current = stage;
    if (stage === null) return;
    const handleWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = stage.getBoundingClientRect();
      setView((prev) =>
        computeCursorZoom({
          current: prev,
          factor: Math.exp(-event.deltaY * 0.002),
          cursorX: event.clientX,
          cursorY: event.clientY,
          centerX: rect.left + rect.width / 2,
          centerY: rect.top + rect.height / 2,
        }),
      );
    };
    stage.addEventListener("wheel", handleWheel, { passive: false });
    return () => {
      stage.removeEventListener("wheel", handleWheel);
      stageRef.current = null;
    };
  }, []);

  const attachSvgHost = useCallback(
    (host: HTMLDivElement | null) => {
      if (host === null || svgMarkup === null) return;
      const fitted = mountFittedDiagramSvg(host, svgMarkup);
      if (fitted !== null) {
        setBaseSize(fitted);
      }
      return () => {
        host.textContent = "";
      };
    },
    [svgMarkup],
  );

  const zoomCentered = (factor: number) => {
    const rect = stageRef.current?.getBoundingClientRect();
    const cx = rect === undefined ? 0 : rect.left + rect.width / 2;
    const cy = rect === undefined ? 0 : rect.top + rect.height / 2;
    setView((prev) =>
      computeCursorZoom({
        current: prev,
        factor,
        cursorX: cx,
        cursorY: cy,
        centerX: cx,
        centerY: cy,
      }),
    );
  };

  const handleKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    switch (event.key) {
      case "+":
      case "=":
        event.preventDefault();
        zoomCentered(1.3);
        break;
      case "-":
        event.preventDefault();
        zoomCentered(1 / 1.3);
        break;
      case "0":
        event.preventDefault();
        setView(INITIAL_PAN_ZOOM);
        break;
      default:
        break;
    }
  };

  const handlePointerMove = (event: PointerEvent<HTMLDivElement>) => {
    if (event.buttons !== 1) return;
    setView((prev) => ({
      scale: prev.scale,
      tx: prev.tx + event.movementX,
      ty: prev.ty + event.movementY,
    }));
  };

  const canvasTransform =
    payload.kind === "svg"
      ? `translate(${String(Math.round(view.tx))}px, ${String(Math.round(view.ty))}px)`
      : `translate(${String(Math.round(view.tx))}px, ${String(Math.round(view.ty))}px) scale(${String(view.scale)})`;

  const svgBoxStyle =
    payload.kind === "svg"
      ? {
          width: `${String(Math.max(40, Math.round(baseSize.width * view.scale)))}px`,
          height: `${String(Math.max(30, Math.round(baseSize.height * view.scale)))}px`,
        }
      : undefined;

  return (
    <dialog
      ref={attachDialog}
      className="iris-diagram-lightbox"
      aria-labelledby={titleId}
      {...LIGHT_DISMISS_ATTRS}
      onClose={() => {
        setView(INITIAL_PAN_ZOOM);
        onClose();
      }}
      onKeyDown={handleKeyDown}
      onClick={(event) => {
        handleDialogBackdropClick(event, event.currentTarget);
      }}
    >
      <div className="iris-diagram-lightbox-shell">
        <LightboxHeaderBar
          titleId={titleId}
          title={payload.title}
          scale={view.scale}
          onZoomOut={() => {
            zoomCentered(1 / 1.3);
          }}
          onZoomIn={() => {
            zoomCentered(1.3);
          }}
          onReset={() => {
            setView(INITIAL_PAN_ZOOM);
          }}
        />
        <div
          ref={attachStage}
          className="iris-diagram-lightbox-stage"
          onPointerMove={handlePointerMove}
          onDoubleClick={() => {
            setView(INITIAL_PAN_ZOOM);
          }}
        >
          <div
            className="iris-diagram-lightbox-canvas"
            style={{ transform: canvasTransform }}
          >
            {payload.kind === "svg" ? (
              <div
                ref={attachSvgHost}
                className="iris-diagram-lightbox-svg"
                style={svgBoxStyle}
              />
            ) : (
              <img
                src={payload.src}
                alt={payload.alt}
                className="iris-diagram-lightbox-img"
              />
            )}
          </div>
        </div>
      </div>
    </dialog>
  );
}

/**
 * Shared native `<dialog closedby="any">` Pan/Zoom Lightbox for Mermaid diagrams,
 * `iris-ui` SVG schematics, and images. SVGs scale via true layout dimensions
 * (never GPU-stretched CSS `transform: scale(...)`) so vector curves and text
 * stay razor-sharp on Retina displays up to 1200% zoom.
 */
export function DiagramLightbox({
  payload,
  onClose,
}: {
  readonly payload: DiagramLightboxPayload | null;
  readonly onClose: () => void;
}): ReactNode {
  if (payload === null) return null;
  return <DiagramLightboxDialog payload={payload} onClose={onClose} />;
}
