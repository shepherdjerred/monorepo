import {
  ArrowUpRight,
  Eraser,
  EyeOff,
  MapPin,
  Pencil,
  Redo2,
  Square,
  Trash2,
  Type,
  Undo2,
} from "lucide-react";
import {
  ANNOTATION_COLORS,
  normalizeRectFromPoints,
  STROKE_WIDTHS,
  type AnnotationAction,
  type AnnotationHistoryState,
} from "#domain/annotations.ts";
import type {
  Annotation,
  AnnotationTool,
  NormalizedPoint,
} from "#domain/schemas.ts";

export type DraftShape =
  | {
      readonly tool: "arrow" | "rect" | "blur";
      readonly start: NormalizedPoint;
      readonly end: NormalizedPoint;
    }
  | {
      readonly tool: "freehand";
      readonly points: NormalizedPoint[];
    };

const TOOLS: readonly {
  readonly id: AnnotationTool;
  readonly label: string;
  readonly icon: typeof MapPin;
}[] = [
  { id: "pin", label: "Pin", icon: MapPin },
  { id: "arrow", label: "Arrow", icon: ArrowUpRight },
  { id: "rect", label: "Box", icon: Square },
  { id: "freehand", label: "Pen", icon: Pencil },
  { id: "text", label: "Text", icon: Type },
  { id: "blur", label: "Blur", icon: EyeOff },
];

export function buildPreviewAnnotation(
  draft: DraftShape,
  color: string,
  strokeWidth: number,
): Annotation | null {
  switch (draft.tool) {
    case "arrow": {
      return {
        id: "__preview__",
        type: "arrow",
        start: draft.start,
        end: draft.end,
        color,
        strokeWidth,
      };
    }
    case "rect": {
      return {
        id: "__preview__",
        type: "rect",
        rect: normalizeRectFromPoints(draft.start, draft.end),
        color,
        strokeWidth,
      };
    }
    case "blur": {
      return {
        id: "__preview__",
        type: "blur",
        rect: normalizeRectFromPoints(draft.start, draft.end),
      };
    }
    case "freehand": {
      return draft.points.length > 0
        ? {
            id: "__preview__",
            type: "freehand",
            points: draft.points,
            color,
            strokeWidth,
          }
        : null;
    }
  }
}

export function finalizeDraftAnnotation(
  draft: DraftShape,
  color: string,
  strokeWidth: number,
): Annotation | null {
  if (draft.tool === "freehand") {
    return draft.points.length >= 2
      ? {
          id: crypto.randomUUID(),
          type: "freehand",
          points: draft.points,
          color,
          strokeWidth,
        }
      : null;
  }
  if (draft.tool === "arrow") {
    const distance = Math.hypot(
      draft.end.x - draft.start.x,
      draft.end.y - draft.start.y,
    );
    return distance >= 0.01
      ? {
          id: crypto.randomUUID(),
          type: "arrow",
          start: draft.start,
          end: draft.end,
          color,
          strokeWidth,
        }
      : null;
  }
  const rect = normalizeRectFromPoints(draft.start, draft.end);
  if (rect.width < 0.01 || rect.height < 0.01) return null;
  return draft.tool === "blur"
    ? { id: crypto.randomUUID(), type: "blur", rect }
    : { id: crypto.randomUUID(), type: "rect", rect, color, strokeWidth };
}

export function AnnotationToolbar({
  state,
  dispatch,
  onClearTextPrompt,
}: {
  readonly state: AnnotationHistoryState;
  readonly dispatch: React.Dispatch<AnnotationAction>;
  readonly onClearTextPrompt: () => void;
}): React.JSX.Element {
  const selectedId = state.selectedId;
  return (
    <div className="bf-toolbar" role="toolbar" aria-label="Annotation tools">
      <div className="bf-tool-group">
        {TOOLS.map((tool) => {
          const Icon = tool.icon;
          return (
            <button
              key={tool.id}
              type="button"
              className="bf-tool-btn"
              aria-pressed={state.tool === tool.id}
              onClick={() => {
                dispatch({ type: "setTool", tool: tool.id });
                onClearTextPrompt();
              }}
            >
              <Icon size={14} aria-hidden="true" />
              <span>{tool.label}</span>
            </button>
          );
        })}
      </div>

      <div className="bf-tool-group" role="group" aria-label="Colors">
        {ANNOTATION_COLORS.map((swatch) => (
          <button
            key={swatch.id}
            type="button"
            className="bf-color-swatch"
            aria-label={`Color ${swatch.label}`}
            aria-pressed={state.color === swatch.value}
            style={{ background: swatch.value }}
            onClick={() => {
              dispatch({ type: "setColor", color: swatch.value });
            }}
          />
        ))}
      </div>

      <div className="bf-tool-group" role="group" aria-label="Stroke width">
        {STROKE_WIDTHS.map((width) => (
          <button
            key={width}
            type="button"
            className="bf-tool-btn"
            aria-label={`Stroke ${String(width)}px`}
            aria-pressed={state.strokeWidth === width}
            onClick={() => {
              dispatch({ type: "setStrokeWidth", strokeWidth: width });
            }}
          >
            {width}px
          </button>
        ))}
      </div>

      <div className="bf-tool-group">
        <button
          type="button"
          className="bf-tool-btn"
          aria-label="Undo"
          disabled={state.past.length === 0}
          onClick={() => {
            dispatch({ type: "undo" });
          }}
        >
          <Undo2 size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="bf-tool-btn"
          aria-label="Redo"
          disabled={state.future.length === 0}
          onClick={() => {
            dispatch({ type: "redo" });
          }}
        >
          <Redo2 size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="bf-tool-btn"
          aria-label="Clear annotations"
          disabled={state.items.length === 0}
          onClick={() => {
            dispatch({ type: "clear" });
          }}
        >
          <Eraser size={14} aria-hidden="true" />
        </button>
        {selectedId !== null && (
          <button
            type="button"
            className="bf-tool-btn"
            aria-label="Delete selected annotation"
            onClick={() => {
              dispatch({ type: "delete", id: selectedId });
            }}
          >
            <Trash2 size={14} aria-hidden="true" />
          </button>
        )}
      </div>
    </div>
  );
}
