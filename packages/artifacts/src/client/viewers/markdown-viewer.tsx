import { Banner, State } from "@shepherdjerred/console-ui";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { keepPreviousData, skipToken, useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { changedLineRanges, type LineRange } from "#client/lib/doc-diff.ts";
import { createMarkdownAnchorAdapter } from "#client/lib/text-selection.ts";
import { DiagramLightbox, type LightboxContent } from "./diagram-lightbox.tsx";
import { MARKDOWN_COMPONENTS } from "./markdown-components.tsx";
import {
  MarkdownRenderContext,
  type MarkdownRenderContextValue,
} from "./markdown/render-context.ts";
import { fetchMarkdownDocument } from "./markdown-diff-rows.ts";
import { remarkWorkbook } from "./markdown/remark-workbook.ts";
import {
  DocumentOutlineRail,
  useMarkdownOutline,
} from "./markdown/outline-rail.tsx";
import { MarkdownSelectionOverlay } from "./markdown/markdown-selection-overlay.tsx";
import { remarkAdmonitions } from "./remark-admonitions.ts";
import { contentFileUrl, type ViewerProps } from "./types.ts";
import { useAdapterRegistration } from "./use-adapter-registration.ts";

const FLASH_DURATION_MS = 2600;
const TOAST_DURATION_MS = 8000;

export type MarkdownViewerProps = ViewerProps & {
  readonly onOpenDiff?: ((baseVersionNumber: number) => void) | undefined;
};
type FlashState = {
  readonly key: number;
  readonly ranges: readonly LineRange[];
  readonly fromVersion: number;
  readonly toVersion: number;
};
type ToastState = {
  readonly key: number;
  readonly fromVersion: number;
  readonly toVersion: number;
  readonly hasChangedEl: boolean;
  readonly offScreen: boolean;
};

const REMARK_PLUGINS: React.ComponentProps<
  typeof ReactMarkdown
>["remarkPlugins"] = [
  remarkGfm,
  remarkDirective,
  remarkAdmonitions,
  remarkWorkbook,
  remarkMath,
];

const REHYPE_PLUGINS: React.ComponentProps<
  typeof ReactMarkdown
>["rehypePlugins"] = [[rehypeKatex, { strict: "ignore", throwOnError: false }]];

function useMarkdownDelta(opts: {
  readonly artifactId: string;
  readonly versionNumber: number;
  readonly text: string | null;
  readonly isPlaceholderData: boolean;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly contentRef: RefObject<HTMLElement | null>;
}) {
  const prevRef = useRef<{
    artifactId: string;
    versionNumber: number;
    text: string;
  } | null>(null);
  const flashKeyRef = useRef(0);
  const firstChangedRef = useRef<Element | null>(null);
  const [flash, setFlash] = useState<FlashState | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);

  useEffect(() => {
    if (opts.text === null || opts.isPlaceholderData) return;
    const prev = prevRef.current;
    if (prev !== null && prev.artifactId !== opts.artifactId) {
      setFlash(null);
      setToast(null);
      firstChangedRef.current = null;
    } else if (
      prev?.artifactId === opts.artifactId &&
      opts.versionNumber > prev.versionNumber &&
      opts.text !== prev.text
    ) {
      flashKeyRef.current += 1;
      const key = flashKeyRef.current;
      firstChangedRef.current = null;
      setFlash({
        key,
        ranges: changedLineRanges(prev.text, opts.text),
        fromVersion: prev.versionNumber,
        toVersion: opts.versionNumber,
      });
      setToast({
        key,
        fromVersion: prev.versionNumber,
        toVersion: opts.versionNumber,
        hasChangedEl: false,
        offScreen: false,
      });
    }
    prevRef.current = {
      artifactId: opts.artifactId,
      versionNumber: opts.versionNumber,
      text: opts.text,
    };
  }, [opts.artifactId, opts.versionNumber, opts.text, opts.isPlaceholderData]);

  useEffect(() => {
    if (flash === null) return;
    const k = flash.key;
    const raf = requestAnimationFrame(() => {
      const scroller = opts.scrollRef.current;
      const content = opts.contentRef.current;
      if (scroller === null || content === null) return;
      const changed = content.querySelectorAll('[data-delta-flash="true"]');
      const first = changed[0] ?? null;
      firstChangedRef.current = first;
      if (first === null) return;
      const sr = scroller.getBoundingClientRect();
      const visible = [...changed].some((el) => {
        const r = el.getBoundingClientRect();
        return r.bottom > sr.top && r.top < sr.bottom;
      });
      setToast((cur) =>
        cur?.key === k
          ? { ...cur, hasChangedEl: true, offScreen: !visible }
          : cur,
      );
    });
    const timer = globalThis.setTimeout(() => {
      setFlash((cur) => (cur?.key === k ? null : cur));
    }, FLASH_DURATION_MS);
    return () => {
      cancelAnimationFrame(raf);
      globalThis.clearTimeout(timer);
    };
  }, [flash, opts.scrollRef, opts.contentRef]);

  const toastKey = toast?.key ?? null;
  useEffect(() => {
    if (toastKey === null) return;
    const timer = globalThis.setTimeout(() => {
      setToast((cur) => (cur?.key === toastKey ? null : cur));
    }, TOAST_DURATION_MS);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [toastKey]);

  const jumpToChange = useCallback(() => {
    firstChangedRef.current?.scrollIntoView({
      behavior: "smooth",
      block: "center",
    });
  }, []);
  const dismissToast = useCallback(() => {
    setToast(null);
  }, []);
  return { flash, toast, jumpToChange, dismissToast };
}

function UpdateToast(props: {
  readonly delta: ReturnType<typeof useMarkdownDelta>;
  readonly onOpenDiff: ((baseVersionNumber: number) => void) | undefined;
}): React.JSX.Element | null {
  const { toast, jumpToChange, dismissToast } = props.delta;
  if (toast === null) return null;
  return (
    <div className="ar-update-toast" data-testid="update-toast" role="status">
      <span>Updated to v{toast.toVersion}</span>
      {toast.hasChangedEl && toast.offScreen ? (
        <button type="button" onClick={jumpToChange}>
          Jump to change
        </button>
      ) : null}
      {props.onOpenDiff === undefined ? null : (
        <button
          type="button"
          onClick={() => {
            props.onOpenDiff?.(toast.fromVersion);
          }}
        >
          View diff
        </button>
      )}
      <button type="button" aria-label="Dismiss" onClick={dismissToast}>
        <XIcon aria-hidden="true" size={14} />
      </button>
    </div>
  );
}

export function MarkdownViewer(props: MarkdownViewerProps): React.JSX.Element {
  const { artifact, version, mode, review, state = null, adapterRef } = props;
  const { onViewChange, onOpenDiff } = props;
  const scrollRef = useRef<HTMLDivElement>(null);
  const shellRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  const [lightbox, setLightbox] = useState<LightboxContent | null>(null);
  const closeLightbox = useCallback(() => {
    setLightbox(null);
  }, []);
  const [layoutTick, setLayoutTick] = useState(0);

  const documentUrl = contentFileUrl(version, version.entryPath);
  const prefix = version.contentUrl;
  const commentMode = review?.commentMode === true;

  const source = useQuery<QueryOutcome<string>>({
    queryKey: ["markdown", documentUrl],
    placeholderData: keepPreviousData,
    queryFn:
      documentUrl === null
        ? skipToken
        : ({ signal }) => fetchMarkdownDocument(documentUrl, signal),
  });
  const markdown = Loaded.fromQueryOutcome(source);
  const text = Loaded.getOrElse(markdown, null);

  const delta = useMarkdownDelta({
    artifactId: artifact.id,
    versionNumber: version.number,
    text,
    isPlaceholderData: source.isPlaceholderData,
    scrollRef,
    contentRef,
  });
  const outline = useMarkdownOutline({
    enabled: mode === "focus",
    text,
    versionId: version.id,
    contentRef,
    scrollRef,
  });
  const onContentViewChange = useCallback(() => {
    onViewChange();
    setLayoutTick((v) => v + 1);
  }, [onViewChange]);
  const handleScroll = useCallback(() => {
    onViewChange();
    outline.updateActive();
  }, [onViewChange, outline]);

  const adapter = useMemo(
    () =>
      createMarkdownAnchorAdapter({
        entryPath: version.entryPath,
        mode,
        getContent: () => contentRef.current,
        getScroller: () => scrollRef.current,
      }),
    [version.entryPath, mode],
  );
  useAdapterRegistration(adapterRef, adapter, onViewChange);

  useEffect(() => {
    const c = contentRef.current;
    const s = shellRef.current;
    if (c === null && s === null) return;
    const observer = new ResizeObserver(onContentViewChange);
    if (c !== null) observer.observe(c);
    if (s !== null) observer.observe(s);
    return () => {
      observer.disconnect();
    };
  }, [onContentViewChange, text]);

  const renderContext = useMemo<MarkdownRenderContextValue>(
    () => ({
      documentUrl,
      prefix,
      onViewChange: onContentViewChange,
      ranges: delta.flash?.ranges ?? [],
      commentMode,
      state,
      onOpenLightbox: setLightbox,
      enableWorkbookEditing: mode === "focus",
    }),
    [
      documentUrl,
      prefix,
      onContentViewChange,
      delta.flash,
      commentMode,
      state,
      mode,
    ],
  );

  if (documentUrl === null || prefix === null)
    return <State kind="empty">This version’s files were deleted.</State>;
  if (markdown.status === "error")
    return (
      <State kind="error">{Loaded.messageOf(markdown.errors[0].error)}</State>
    );
  if (markdown.status === "loading")
    return <State kind="loading">Loading document…</State>;

  return (
    <div className="ar-md-container">
      {mode === "focus" ? (
        <DocumentOutlineRail
          entries={outline.entries}
          activeId={outline.activeId}
          pinned={outline.pinned}
          onTogglePin={outline.togglePin}
          onSelect={outline.select}
        />
      ) : null}
      <div
        className="ar-md-scroll"
        ref={scrollRef}
        onScroll={handleScroll}
        data-testid="markdown-scroll"
      >
        {markdown.status === "degraded" && (
          <Banner severity="warning" role="status">
            Showing the last available document. The refresh failed.
          </Banner>
        )}
        <div className="ar-md-shell" ref={shellRef}>
          <article
            className="ar-md"
            ref={contentRef}
            aria-label={artifact.title}
            data-commenting={commentMode}
          >
            <MarkdownRenderContext value={renderContext}>
              <ReactMarkdown
                remarkPlugins={REMARK_PLUGINS}
                rehypePlugins={REHYPE_PLUGINS}
                components={MARKDOWN_COMPONENTS}
              >
                {markdown.data}
              </ReactMarkdown>
            </MarkdownRenderContext>
          </article>
          <MarkdownSelectionOverlay
            mode={mode}
            review={review}
            artifactId={artifact.id}
            versionId={version.id}
            entryPath={version.entryPath}
            text={text}
            layoutTick={layoutTick}
            contentRef={contentRef}
            shellRef={shellRef}
          />
        </div>
      </div>
      <DiagramLightbox content={lightbox} onClose={closeLightbox} />
      <UpdateToast delta={delta} onOpenDiff={onOpenDiff} />
    </div>
  );
}
