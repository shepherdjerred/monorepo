import { Banner, State } from "@shepherdjerred/console-ui";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { keepPreviousData, skipToken, useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import rehypeKatex from "rehype-katex";
import remarkDirective from "remark-directive";
import remarkGfm from "remark-gfm";
import remarkMath from "remark-math";
import { changedLineRanges, type LineRange } from "#client/lib/doc-diff.ts";
import { DiagramLightbox, type LightboxContent } from "./diagram-lightbox.tsx";
import {
  DocumentOutlineRail,
  MARKDOWN_COMPONENTS,
  MarkdownRenderContext,
  slugifyHeading,
  type MarkdownRenderContextValue,
  type TocEntry,
} from "./markdown-components.tsx";
import { fetchMarkdownDocument } from "./markdown-diff-rows.ts";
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
  adapterRef,
  onViewChange,
  onOpenDiff,
}: MarkdownViewerProps): React.JSX.Element {
  const scrollRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLElement>(null);
  const prevRef = useRef<{
    artifactId: string;
    versionNumber: number;
    text: string;
  } | null>(null);
  const flashKeyRef = useRef(0);
  const firstChangedRef = useRef<Element | null>(null);

  const [flash, setFlash] = useState<FlashState | null>(null);
  const [toast, setToast] = useState<ToastState | null>(null);
  const [lightbox, setLightbox] = useState<LightboxContent | null>(null);
  const [tocEntries, setTocEntries] = useState<readonly TocEntry[]>([]);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [tocPinned, setTocPinned] = useState(false);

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

  useEffect(() => {
    if (text === null || source.isPlaceholderData) return;
    const prev = prevRef.current;
    if (prev !== null && prev.artifactId !== artifact.id) {
      setFlash(null);
      setToast(null);
      firstChangedRef.current = null;
    } else if (
      prev !== null &&
      prev.artifactId === artifact.id &&
      version.number > prev.versionNumber &&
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
        toVersion: version.number,
      });
      setToast({
        key,
        fromVersion: prev.versionNumber,
        toVersion: version.number,
        hasChangedEl: false,
        offScreen: false,
      });
    }
    prevRef.current = {
      artifactId: artifact.id,
      versionNumber: version.number,
      text,
    };
  }, [artifact.id, version.number, text, source.isPlaceholderData]);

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
  }, [flash]);

  useEffect(() => {
    const content = contentRef.current;
    if (mode !== "focus" || content === null || text === null) {
      setTocEntries([]);
      setActiveHeadingId(null);
      return;
    }
    const counts = new Map<string, number>();
    const found: TocEntry[] = [];
    for (const heading of content.querySelectorAll("h2, h3")) {
      const label = heading.textContent.trim();
      if (label === "") continue;
      const base = slugifyHeading(label);
      const count = (counts.get(base) ?? 0) + 1;
      counts.set(base, count);
      const id =
        count === 1 ? `ar-sec-${base}` : `ar-sec-${base}-${String(count)}`;
      heading.id = id;
      found.push({
        id,
        text: label,
        level: heading.tagName === "H2" ? 2 : 3,
      });
    }
    setTocEntries(found);
    setActiveHeadingId(found[0]?.id ?? null);
  }, [mode, text, version.id]);

  const updateActiveHeading = useCallback(() => {
    const scroller = scrollRef.current;
    const content = contentRef.current;
    if (scroller === null || content === null || tocEntries.length === 0)
      return;
    const threshold = scroller.getBoundingClientRect().top + 110;
    let current = tocEntries[0]?.id ?? null;
    for (const entry of tocEntries) {
      const el = content.querySelector(`#${CSS.escape(entry.id)}`);
      if (el !== null && el.getBoundingClientRect().top <= threshold) {
        current = entry.id;
      }
    }
    setActiveHeadingId(current);
  }, [tocEntries]);

  const handleScroll = useCallback(() => {
    onViewChange();
    updateActiveHeading();
  }, [onViewChange, updateActiveHeading]);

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
      ranges: flash?.ranges ?? [],
      commentMode,
      onOpenLightbox: setLightbox,
    }),
    [documentUrl, prefix, onViewChange, flash, commentMode],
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
              entries={tocEntries}
              activeId={activeHeadingId}
              pinned={tocPinned}
              onTogglePin={() => {
                setTocPinned((current) => !current);
              }}
              onSelect={(id) => {
                const target = contentRef.current?.querySelector(
                  `#${CSS.escape(id)}`,
                );
                target?.scrollIntoView({ behavior: "smooth", block: "start" });
                setActiveHeadingId(id);
              }}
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
      {toast === null ? null : (
        <UpdateToast
          toast={toast}
          onJump={() => {
            firstChangedRef.current?.scrollIntoView({
              behavior: "smooth",
              block: "center",
            });
          }}
          onOpenDiff={onOpenDiff}
          onDismiss={() => {
            setToast(null);
          }}
        />
      )}
    </div>
  );
}
