import { useEffect, useMemo, type RefObject } from "react";
import {
  contains,
  contentAnchor,
  contentAnchorToClient,
} from "#client/lib/geometry.ts";
import type { AnchorAdapter, ViewerProps } from "./types.ts";

/**
 * Publishes a viewer's AnchorAdapter to the stage for as long as it is mounted
 * and tells the stage to reposition pins once it is registered.
 */
export function useAdapterRegistration(
  adapterRef: ViewerProps["adapterRef"],
  adapter: AnchorAdapter,
  onViewChange: () => void,
): void {
  useEffect(() => {
    adapterRef.current = adapter;
    onViewChange();
    return () => {
      adapterRef.current = null;
    };
  }, [adapter, adapterRef, onViewChange]);
}

/**
 * Shared `doc` anchor adapter + content ResizeObserver used by scrolled
 * document viewers (Markdown and source-code file previews).
 */
export function useDocAnchorAdapter(options: {
  readonly entryPath: string;
  readonly contentRef: RefObject<HTMLElement | null>;
  readonly scrollRef: RefObject<HTMLElement | null>;
  readonly adapterRef: ViewerProps["adapterRef"];
  readonly onViewChange: () => void;
  readonly observeKey?: string | null;
}): void {
  const {
    entryPath,
    contentRef,
    scrollRef,
    adapterRef,
    onViewChange,
    observeKey,
  } = options;

  const adapter = useMemo<AnchorAdapter>(
    () => ({
      toAnchor(point) {
        const content = contentRef.current;
        if (content === null) return null;
        const rect = content.getBoundingClientRect();
        return contains(rect, point)
          ? contentAnchor(entryPath, rect, point)
          : null;
      },
      toClient(anchor) {
        const content = contentRef.current;
        return content === null || anchor.type !== "doc"
          ? null
          : contentAnchorToClient(anchor, content.getBoundingClientRect());
      },
      reveal(anchor) {
        const content = contentRef.current;
        const scroller = scrollRef.current;
        if (content === null || scroller === null || anchor.type !== "doc")
          return;
        const ratio = content.getBoundingClientRect().width / anchor.docWidth;
        scroller.scrollTo({ top: Math.max(0, anchor.y * ratio - 120) });
      },
    }),
    [contentRef, entryPath, scrollRef],
  );

  useAdapterRegistration(adapterRef, adapter, onViewChange);

  useEffect(() => {
    const content = contentRef.current;
    if (content === null) return;
    const observer = new ResizeObserver(onViewChange);
    observer.observe(content);
    return () => {
      observer.disconnect();
    };
  }, [contentRef, onViewChange, observeKey]);
}
