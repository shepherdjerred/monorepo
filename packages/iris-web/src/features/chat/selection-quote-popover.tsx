import { Quote, X } from "lucide-react";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type DragEvent,
  type RefObject,
} from "react";
import type { PasteChip } from "#src/features/chat/composer-parts.tsx";

const LARGE_PASTE_CHARS = 1000;
const LARGE_PASTE_LINES = 15;

const MIN_QUOTE_CHARS = 2;
const MAX_QUOTE_CHARS = 1200;
const POPOVER_HALF_WIDTH = 56;
const POPOVER_HEIGHT = 34;
const MIN_POPOVER_TOP = 60;
const COMPOSER_CLEARANCE_PX = 48;
const MESSAGE_SELECTOR = ".iris-message, .iris-message-row";
const IGNORED_SELECTOR =
  ".iris-message-actions, .iris-message-user-footer, .iris-user-edit-box";

type QuotePopoverState = {
  readonly text: string;
  readonly left: number;
  readonly top: number;
};

function resolveElement(node: Node | null): Element | null {
  if (node === null) return null;
  return node instanceof Element ? node : node.parentElement;
}

function isFocusedInTextControl(): boolean {
  const active = document.activeElement;
  if (active === null) return false;
  return active.tagName === "TEXTAREA" || active.tagName === "INPUT";
}

function findMessageRange(
  container: HTMLElement,
  selection: Selection,
): Range | null {
  const range = selection.getRangeAt(0);
  const startEl = resolveElement(range.startContainer);
  const endEl = resolveElement(range.endContainer);
  if (startEl === null || endEl === null) return null;

  const startMsg = startEl.closest(MESSAGE_SELECTOR);
  const endMsg = endEl.closest(MESSAGE_SELECTOR);
  if (
    startMsg === null ||
    startMsg !== endMsg ||
    !container.contains(startMsg)
  ) {
    return null;
  }
  if (
    startEl.closest(IGNORED_SELECTOR) !== null ||
    endEl.closest(IGNORED_SELECTOR) !== null
  ) {
    return null;
  }
  return range;
}

function getComposerTop(container: HTMLElement): number {
  const dock =
    container.querySelector(".iris-composer-dock") ??
    document.querySelector(".iris-composer-dock");
  if (dock === null) return window.innerHeight;
  const dockRect = dock.getBoundingClientRect();
  return dockRect.height > 0 ? dockRect.top : window.innerHeight;
}

function computePopoverCoords(
  rect: DOMRect,
  composerTop: number,
): {
  readonly left: number;
  readonly top: number;
} | null {
  const visibleBottom = Math.min(window.innerHeight, composerTop);
  if (rect.bottom < MIN_POPOVER_TOP - 8 || rect.top > visibleBottom) {
    return null;
  }
  const centerX = rect.left + rect.width / 2;
  const minLeft = 12 + POPOVER_HALF_WIDTH;
  const maxLeft = Math.max(
    minLeft,
    window.innerWidth - 12 - POPOVER_HALF_WIDTH,
  );
  const left = Math.min(Math.max(minLeft, centerX), maxLeft);
  const maxTop = Math.max(
    MIN_POPOVER_TOP,
    Math.min(
      window.innerHeight - COMPOSER_CLEARANCE_PX,
      composerTop - COMPOSER_CLEARANCE_PX,
    ),
  );
  const aboveTop = rect.top - POPOVER_HEIGHT - 10;
  const belowTop = rect.bottom + 10;
  const preferred =
    aboveTop >= MIN_POPOVER_TOP
      ? aboveTop
      : belowTop <= maxTop
        ? belowTop
        : MIN_POPOVER_TOP;
  const top = Math.min(Math.max(MIN_POPOVER_TOP, preferred), maxTop);
  return { left, top };
}

function readMessageSelection(
  container: HTMLElement | null,
): QuotePopoverState | null {
  if (container === null || isFocusedInTextControl()) return null;
  const selection = globalThis.getSelection();
  if (
    selection === null ||
    selection.isCollapsed ||
    selection.rangeCount === 0
  ) {
    return null;
  }
  const rawText = selection.toString().trim();
  if (rawText.length < MIN_QUOTE_CHARS) return null;
  const text =
    rawText.length > MAX_QUOTE_CHARS
      ? `${rawText.slice(0, MAX_QUOTE_CHARS - 1).trimEnd()}…`
      : rawText;
  const range = findMessageRange(container, selection);
  if (range === null) return null;
  const rect = range.getBoundingClientRect();
  if (rect.width === 0 && rect.height === 0) return null;
  const coords = computePopoverCoords(rect, getComposerTop(container));
  if (coords === null) return null;
  return { text, ...coords };
}

export function maybeBuildPasteChip(pasted: string): PasteChip | null {
  const lines = pasted.split("\n").length;
  if (pasted.length <= LARGE_PASTE_CHARS && lines <= LARGE_PASTE_LINES) {
    return null;
  }
  return {
    id: `paste-${crypto.randomUUID().slice(0, 6)}`,
    label: `Pasted text (${String(lines)} lines, ${String(pasted.length)} chars)`,
    text: pasted,
  };
}

export function extractClipboardFiles(data: DataTransfer): File[] {
  const files: File[] = [];
  for (const item of data.items) {
    if (item.kind === "file") {
      const file = item.getAsFile();
      if (file !== null) files.push(file);
    }
  }
  return files;
}

export function formatQuotedMarkdown(quotedText: string | null): string | null {
  const trimmed = quotedText?.trim() ?? "";
  if (trimmed === "") return null;
  return trimmed
    .split("\n")
    .map((line) => `> ${line}`)
    .join("\n");
}

export function ComposerQuoteChip({
  quotedText,
  onClear,
}: {
  readonly quotedText: string | null;
  readonly onClear: () => void;
}) {
  if (quotedText === null) return null;
  return (
    <div className="iris-quote-chip">
      <div className="iris-quote-chip-body">
        <Quote size={13} aria-hidden="true" className="iris-quote-chip-icon" />
        <span className="iris-quote-chip-text">{quotedText}</span>
      </div>
      <button
        type="button"
        className="iris-icon-btn"
        aria-label="Remove quoted text"
        onClick={onClear}
      >
        <X size={13} aria-hidden="true" />
      </button>
    </div>
  );
}

export function useViewportFileDrop() {
  const dragDepthRef = useRef(0);
  const [dragActive, setDragActive] = useState(false);
  const [droppedBatch, setDroppedBatch] = useState<{
    readonly id: number;
    readonly files: readonly File[];
  } | null>(null);

  return {
    dragActive,
    droppedBatch,
    clearDroppedBatch: useCallback(() => {
      setDroppedBatch(null);
    }, []),
    dragProps: {
      onDragEnter: (event: DragEvent<HTMLElement>) => {
        if (![...event.dataTransfer.types].includes("Files")) return;
        event.preventDefault();
        dragDepthRef.current += 1;
        setDragActive(true);
      },
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (![...event.dataTransfer.types].includes("Files")) return;
        event.preventDefault();
        event.dataTransfer.dropEffect = "copy";
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (![...event.dataTransfer.types].includes("Files")) return;
        dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
        if (dragDepthRef.current === 0) setDragActive(false);
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        dragDepthRef.current = 0;
        setDragActive(false);
        const files = [...event.dataTransfer.files];
        if (files.length === 0) return;
        event.preventDefault();
        setDroppedBatch((prev) => ({ id: (prev?.id ?? 0) + 1, files }));
      },
    },
  };
}

export function SelectionQuotePopover({
  containerRef,
  onQuote,
}: {
  readonly containerRef: RefObject<HTMLElement | null>;
  readonly onQuote: (quoteText: string) => void;
}) {
  const [popover, setPopover] = useState<QuotePopoverState | null>(null);
  const pointerDownRef = useRef(false);
  const rafIdRef = useRef<number | null>(null);

  useEffect(() => {
    const syncSelection = () => {
      setPopover(readMessageSelection(containerRef.current));
    };
    const cancelPendingSync = () => {
      if (rafIdRef.current === null) return;
      cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    };
    const scheduleSync = () => {
      if (rafIdRef.current !== null) return;
      rafIdRef.current = requestAnimationFrame(() => {
        rafIdRef.current = null;
        if (!pointerDownRef.current) syncSelection();
      });
    };
    const isInsidePopover = (target: EventTarget | null) =>
      target instanceof Element &&
      target.closest(".iris-quote-popover") !== null;
    const onPointerDown = (event: PointerEvent) => {
      if (isInsidePopover(event.target)) return;
      pointerDownRef.current = true;
      cancelPendingSync();
      setPopover(null);
    };
    const onPointerUp = (event: PointerEvent) => {
      if (isInsidePopover(event.target)) return;
      pointerDownRef.current = false;
      scheduleSync();
    };
    const onPointerCancel = () => {
      pointerDownRef.current = false;
      scheduleSync();
    };
    const onSelectionChange = () => {
      if (pointerDownRef.current) return;
      scheduleSync();
    };
    const onKeyUp = () => {
      if (!pointerDownRef.current) scheduleSync();
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        cancelPendingSync();
        setPopover(null);
      }
    };

    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("pointerup", onPointerUp);
    document.addEventListener("pointercancel", onPointerCancel);
    document.addEventListener("selectionchange", onSelectionChange);
    document.addEventListener("keyup", onKeyUp);
    document.addEventListener("keydown", onKeyDown);
    globalThis.addEventListener("resize", scheduleSync, { passive: true });
    const container = containerRef.current;
    container?.addEventListener("scroll", scheduleSync, {
      capture: true,
      passive: true,
    });

    return () => {
      cancelPendingSync();
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("pointerup", onPointerUp);
      document.removeEventListener("pointercancel", onPointerCancel);
      document.removeEventListener("selectionchange", onSelectionChange);
      document.removeEventListener("keyup", onKeyUp);
      document.removeEventListener("keydown", onKeyDown);
      globalThis.removeEventListener("resize", scheduleSync);
      container?.removeEventListener("scroll", scheduleSync, { capture: true });
    };
  }, [containerRef]);

  if (popover === null) return null;

  return (
    <div
      className="iris-quote-popover"
      role="toolbar"
      aria-label="Selection actions"
      style={{
        left: `${String(Math.round(popover.left))}px`,
        top: `${String(Math.round(popover.top))}px`,
      }}
    >
      <button
        type="button"
        className="iris-quote-popover-btn"
        aria-label="Quote selection in reply"
        onPointerDown={(event) => {
          event.preventDefault();
        }}
        onMouseDown={(event) => {
          event.preventDefault();
        }}
        onClick={() => {
          const text = popover.text;
          globalThis.getSelection()?.removeAllRanges();
          setPopover(null);
          onQuote(text);
        }}
      >
        <Quote size={13} aria-hidden="true" />
        <span>Ask Iris</span>
      </button>
    </div>
  );
}
