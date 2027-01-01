import { useCallback, useState } from "react";
import {
  drawAnnotationsOnCanvas,
  type LoadedImage,
} from "#capture/canvas-renderer.ts";
import {
  nextPinNumber,
  normalizePoint,
  type AnnotationAction,
  type AnnotationHistoryState,
} from "#domain/annotations.ts";
import type { Annotation, NormalizedPoint } from "#domain/schemas.ts";
import {
  AnnotationToolbar,
  buildPreviewAnnotation,
  finalizeDraftAnnotation,
  type DraftShape,
} from "./annotation-toolbar.tsx";

type AnnotationCanvasProps = {
  readonly screenshotDataUrl: string;
  readonly state: AnnotationHistoryState;
  readonly dispatch: React.Dispatch<AnnotationAction>;
  readonly onPinAdded?: (pinId: string) => void;
};

type TextPromptState = {
  readonly point: NormalizedPoint;
  readonly value: string;
};

function pointFromCanvasEvent(
  event: React.PointerEvent<HTMLCanvasElement>,
): NormalizedPoint {
  const rect = event.currentTarget.getBoundingClientRect();
  return normalizePoint({
    x: rect.width > 0 ? (event.clientX - rect.left) / rect.width : 0,
    y: rect.height > 0 ? (event.clientY - rect.top) / rect.height : 0,
  });
}

function focusTextPromptInput(input: HTMLInputElement | null): void {
  if (input !== null && input.dataset["bfFocused"] !== "1") {
    input.dataset["bfFocused"] = "1";
    input.focus();
  }
}

export function AnnotationCanvas({
  screenshotDataUrl,
  state,
  dispatch,
  onPinAdded,
}: AnnotationCanvasProps): React.JSX.Element {
  const [loaded, setLoaded] = useState<LoadedImage | null>(null);
  const [draft, setDraft] = useState<DraftShape | null>(null);
  const [textPrompt, setTextPrompt] = useState<TextPromptState | null>(null);

  const paintCanvas = useCallback(
    (canvas: HTMLCanvasElement | null) => {
      if (canvas === null || loaded === null) return;
      canvas.width = loaded.width;
      canvas.height = loaded.height;
      const ctx = canvas.getContext("2d");
      if (ctx === null) return;

      ctx.clearRect(0, 0, loaded.width, loaded.height);
      ctx.drawImage(loaded.image, 0, 0);

      const previewItems: Annotation[] = [...state.items];
      if (draft !== null) {
        const preview = buildPreviewAnnotation(
          draft,
          state.color,
          state.strokeWidth,
        );
        if (preview !== null) {
          previewItems.push(preview);
        }
      }
      drawAnnotationsOnCanvas(ctx, previewItems);
    },
    [loaded, state.items, state.color, state.strokeWidth, draft],
  );

  const commitTextPrompt = () => {
    if (textPrompt === null) return;
    const trimmed = textPrompt.value.trim();
    if (trimmed.length > 0) {
      dispatch({
        type: "add",
        annotation: {
          id: crypto.randomUUID(),
          type: "text",
          x: textPrompt.point.x,
          y: textPrompt.point.y,
          color: state.color,
          text: trimmed,
          fontSize: 16,
        },
      });
    }
    setTextPrompt(null);
  };

  return (
    <div className="bf-stage-col">
      <AnnotationToolbar
        state={state}
        dispatch={dispatch}
        onClearTextPrompt={() => {
          setTextPrompt(null);
        }}
      />

      <div className="bf-canvas-wrap">
        <div className="bf-canvas-frame">
          <img
            src={screenshotDataUrl}
            alt=""
            hidden
            onLoad={(event) => {
              const img = event.currentTarget;
              setLoaded({
                image: img,
                width: img.naturalWidth || img.width,
                height: img.naturalHeight || img.height,
              });
            }}
          />
          <canvas
            ref={paintCanvas}
            className="bf-canvas"
            aria-label="Screenshot annotation canvas"
            onPointerDown={(event) => {
              if (event.button !== 0) return;
              const point = pointFromCanvasEvent(event);
              if (state.tool === "pin") {
                const id = crypto.randomUUID();
                dispatch({
                  type: "add",
                  annotation: {
                    id,
                    type: "pin",
                    number: nextPinNumber(state.items),
                    x: point.x,
                    y: point.y,
                    color: state.color,
                    note: "",
                  },
                });
                onPinAdded?.(id);
                return;
              }
              if (state.tool === "text") {
                setTextPrompt({ point, value: "" });
                return;
              }
              event.currentTarget.setPointerCapture(event.pointerId);
              if (state.tool === "freehand") {
                setDraft({ tool: "freehand", points: [point] });
              } else {
                setDraft({ tool: state.tool, start: point, end: point });
              }
            }}
            onPointerMove={(event) => {
              if (draft === null) return;
              const point = pointFromCanvasEvent(event);
              if (draft.tool === "freehand") {
                setDraft({
                  tool: "freehand",
                  points: [...draft.points, point],
                });
              } else {
                setDraft({ ...draft, end: point });
              }
            }}
            onPointerUp={() => {
              if (draft === null) return;
              const finalized = finalizeDraftAnnotation(
                draft,
                state.color,
                state.strokeWidth,
              );
              if (finalized !== null) {
                dispatch({ type: "add", annotation: finalized });
              }
              setDraft(null);
            }}
          />

          {textPrompt !== null && (
            <div
              className="bf-inline-text-editor"
              style={{
                left: `${String(Math.min(72, textPrompt.point.x * 100))}%`,
                top: `${String(Math.min(82, textPrompt.point.y * 100))}%`,
              }}
            >
              <input
                ref={focusTextPromptInput}
                type="text"
                aria-label="Annotation label text"
                placeholder="Label text…"
                value={textPrompt.value}
                onChange={(event) => {
                  setTextPrompt({ ...textPrompt, value: event.target.value });
                }}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    event.preventDefault();
                    commitTextPrompt();
                  } else if (event.key === "Escape") {
                    event.preventDefault();
                    event.stopPropagation();
                    setTextPrompt(null);
                  }
                }}
              />
              <button
                type="button"
                className="bf-btn"
                data-variant="primary"
                onClick={commitTextPrompt}
              >
                Add
              </button>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
