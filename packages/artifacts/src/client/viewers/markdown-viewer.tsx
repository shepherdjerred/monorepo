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
import { DiagramLightbox, type LightboxContent } from "./diagram-lightbox.tsx";
import {
  MARKDOWN_COMPONENTS,
  MarkdownRenderContext,
  type MarkdownRenderContextValue,
} from "./markdown-components.tsx";
import { fetchMarkdownDocument } from "./markdown-diff-rows.ts";
import {
  DocumentOutlineRail,
  useMarkdownOutline,
} from "./markdown/outline-rail.tsx";
import { remarkAdmonitions } from "./remark-admonitions.ts";
import { contentFileUrl, type ViewerProps } from "./types.ts";
import { useDocAnchorAdapter } from "./use-adapter-registration.ts";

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
  remarkMath,
];

const REHYPE_PLUGINS: React.ComponentProps<
  typeof ReactMarkdown
>["rehypePlugins"] = [[rehypeKatex, { strict: "ignore", throwOnError: false }]];

function useMarkdownDelta(options: {
  readonly artifactId: string;
  readonly versionNumber: number;
  readonly text: string | null;
  readonly isPlaceholderData: boolean;
  readonly scrollRef: RefObject<HTMLDivElement | null>;
  readonly contentRef: RefObject<HTMLElement | null>;
}) {
  const {
    artifactId,
    versionNumber,
    text,
    isPlaceholderData,
    scrollRef,
    contentRef,
  } = options;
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
    if (text === null || isPlaceholderData) return;
    const prev = prevRef.current;
    if (prev !== null && prev.artifactId !== artifactId) {
      setFlash(null);
      setToast(null);
      firstChangedRef.current = null;
    } else if (
      prev?.artifactId === artifactId &&
      versionNumber > prev.versionNumber &&
      text !== prev.text
    ) {
      const ranges = changedLineRanges(prev.text, text);
      flashKeyRef.current += 1;
      const key = flashKeyRef.current;
      firstChangedRef.current = null;
      setFlash({
        key,
        ranges,
        fromVersion: prev.versionNumber,
        toVersion: versionNumber,
      });
      setToast({
        key,
        fromVersion: prev.versionNumber,
        toVersion: versionNumber,
        hasChangedEl: false,
        offScreen: false,
      });
    }
    prevRef.current = { artifactId, versionNumber, text };
  }, [artifactId, versionNumber, text, isPlaceholderData]);

  useEffect(() => {
    if (flash === null) return;
    const flashKey = flash.key;
    const timer = globalThis.setTimeout(() => {
      setFlash((current) => (current?.key === flashKey ? null : current));
    }, FLASH_DURATION_MS);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [flash]);

  const toastKey = toast?.key ?? null;
  useEffect(() => {
    if (toastKey === null) return;
    const timer = globalThis.setTimeout(() => {
      setToast((current) => (current?.key === toastKey ? null : current));
    }, TOAST_DURATION_MS);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [toastKey]);

  useEffect(() => {
    if (flash === null) return;
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (scroller === null || content === null) return;
    const changed = content.querySelectorAll('[data-delta-flash="true"]');
    const first = changed[0] ?? null;
    firstChangedRef.current = first;
    if (first === null) return;
    const scrollerRect = scroller.getBoundingClientRect();
    const anyVisible = [...changed].some((element) => {
      const rect = element.getBoundingClientRect();
      return rect.bottom > scrollerRect.top && rect.top < scrollerRect.bottom;
    });
    setToast((current) =>
      current !== null && current.key === flash.key
        ? { ...current, hasChangedEl: true, offScreen: !anyVisible }
        : current,
    );
  }, [flash, scrollRef, contentRef]);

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

function UpdateToast({
  toast,
  onJump,
  onOpenDiff,
  onDismiss,
}: {
  readonly toast: ToastState;
  readonly onJump: () => void;
  readonly onOpenDiff: ((baseVersionNumber: number) => void) | undefined;
  readonly onDismiss: () => void;
}): React.JSX.Element {
  return (
    <div className="ar-update-toast" data-testid="update-toast" role="status">
      <span>Updated to v{toast.toVersion}</span>
      {toast.hasChangedEl && toast.offScreen ? (
        <button type="button" onClick={onJump}>
          Jump to change
        </button>
      ) : null}
      {onOpenDiff === undefined ? null : (
        <button
          type="button"
          onClick={() => {
            onOpenDiff(toast.fromVersion);
          }}
        >
          View diff
        </button>
      )}
      <button type="button" aria-label="Dismiss" onClick={onDismiss}>
        <XIcon aria-hidden="true" size={14} />
      </button>
    </div>
  );
}

export function MarkdownViewer({
  artifact,
  version,
  mode,
  review,
  state = null,
  adapterRef,
  onViewChange,
  onOpenDiff,
}: MarkdownViewerProps): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  const [lightbox, setLightbox] = useState<LightboxContent | null>(null);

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

  const handleScroll = useCallback(() => {
    onViewChange();
    outline.updateActive();
  }, [onViewChange, outline]);

  useDocAnchorAdapter({
    entryPath: version.entryPath,
    contentRef,
    scrollRef,
    adapterRef,
    onViewChange,
    observeKey: text,
  });

  const renderContext = useMemo<MarkdownRenderContextValue>(
    () => ({
      documentUrl,
      prefix,
      onViewChange,
      ranges: delta.flash?.ranges ?? [],
      commentMode,
      state,
      onOpenLightbox: setLightbox,
    }),
    [documentUrl, prefix, onViewChange, delta.flash, commentMode, state],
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
        <div className="ar-md-shell">
          {mode === "focus" ? (
            <DocumentOutlineRail
              entries={outline.entries}
              activeId={outline.activeId}
              pinned={outline.pinned}
              onTogglePin={outline.togglePin}
              onSelect={outline.select}
            />
          ) : null}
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
        </div>
      </div>
      <DiagramLightbox
        content={lightbox}
        onClose={() => {
          setLightbox(null);
        }}
      />
      {delta.toast === null ? null : (
        <UpdateToast
          toast={delta.toast}
          onJump={delta.jumpToChange}
          onOpenDiff={onOpenDiff}
          onDismiss={delta.dismissToast}
        />
      )}
    </div>
  );
}
