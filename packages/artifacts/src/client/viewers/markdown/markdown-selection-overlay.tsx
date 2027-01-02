import { MessageSquarePlusIcon } from "lucide-react";
import { useCallback, useEffect, useState, type RefObject } from "react";
import { anchorLabel } from "#client/lib/pins.ts";
import {
  computeThreadHighlights,
  observeTextSelection,
  type SelectionDraft,
  type ThreadHighlight,
} from "#client/lib/text-selection.ts";
import type { ReviewState, ViewerMode } from "#client/viewers/types.ts";

export type MarkdownSelectionOverlayProps = {
  readonly mode: ViewerMode;
  readonly review: ReviewState | null;
  readonly artifactId: string;
  readonly versionId: string;
  readonly entryPath: string;
  readonly text: string | null;
  readonly layoutTick: number;
  readonly contentRef: RefObject<HTMLElement | null>;
  readonly shellRef: RefObject<HTMLDivElement | null>;
};

function useMarkdownTextReview(props: MarkdownSelectionOverlayProps) {
  const {
    mode,
    review,
    artifactId,
    versionId,
    entryPath,
    text,
    layoutTick,
    contentRef,
    shellRef,
  } = props;
  const [highlights, setHighlights] = useState<readonly ThreadHighlight[]>([]);
  const [draftState, setDraftState] = useState<{
    readonly key: string;
    readonly draft: SelectionDraft;
  } | null>(null);
  const canSelect =
    mode === "focus" && review !== null && !review.commentMode && text !== null;
  const selKey = `${String(canSelect)}:${artifactId}:${versionId}`;
  const draft =
    canSelect && draftState?.key === selKey ? draftState.draft : null;
  useEffect(() => {
    if (!canSelect) return;
    return observeTextSelection({
      entryPath,
      getContent: () => contentRef.current,
      getShell: () => shellRef.current,
      onDraft: (next) => {
        setDraftState(next === null ? null : { key: selKey, draft: next });
      },
    });
  }, [canSelect, entryPath, contentRef, shellRef, selKey]);

  const pins = mode === "focus" ? review?.pins : undefined;
  const selectedId = review?.selectedId ?? null;
  const canHighlight = text !== null && pins !== undefined && pins.length > 0;
  useEffect(() => {
    if (!canHighlight) return;
    const rafId = requestAnimationFrame(() => {
      const c = contentRef.current;
      const s = shellRef.current;
      if (c !== null && s !== null) {
        setHighlights(computeThreadHighlights(c, s, pins, selectedId));
      }
    });
    return () => {
      cancelAnimationFrame(rafId);
    };
  }, [
    canHighlight,
    text,
    versionId,
    pins,
    selectedId,
    layoutTick,
    contentRef,
    shellRef,
  ]);

  const clearDraft = useCallback(() => {
    setDraftState(null);
  }, []);
  return {
    highlights: canHighlight ? highlights : [],
    draft,
    clearDraft,
  };
}

export function MarkdownSelectionOverlay(
  props: MarkdownSelectionOverlayProps,
): React.JSX.Element | null {
  const { review, entryPath } = props;
  const { highlights, draft, clearDraft } = useMarkdownTextReview(props);
  if (review === null) return null;
  return (
    <>
      {highlights.length === 0 ? null : (
        <div className="ar-text-hl-layer" data-testid="text-highlights">
          {highlights.map((hl) =>
            hl.rects.map((r, idx) => (
              <button
                key={`${hl.threadId}-${String(idx)}`}
                type="button"
                className="ar-text-hl"
                data-testid="text-highlight"
                data-thread-id={hl.threadId}
                data-selected={hl.selected}
                data-resolved={hl.resolved}
                aria-label={
                  idx === 0
                    ? `Highlighted comment: ${anchorLabel({ type: "text", path: entryPath, quote: hl.quote })}`
                    : undefined
                }
                aria-hidden={idx > 0 ? true : undefined}
                tabIndex={idx === 0 ? 0 : -1}
                style={r}
                onClick={(e) => {
                  e.stopPropagation();
                  review.onSelect(hl.threadId);
                }}
              />
            )),
          )}
        </div>
      )}
      {draft === null ? null : (
        <button
          type="button"
          className="ar-sel-comment-btn"
          data-testid="selection-comment-btn"
          style={draft.pos}
          onMouseDown={(e) => {
            e.preventDefault();
          }}
          onClick={(e) => {
            const r = e.currentTarget.getBoundingClientRect();
            review.onPlace(draft.anchor, {
              x: r.right,
              y: r.top + r.height / 2,
            });
            clearDraft();
          }}
        >
          <MessageSquarePlusIcon aria-hidden="true" size={14} />
          <span>Comment</span>
        </button>
      )}
    </>
  );
}
