import { Banner, State } from "@shepherdjerred/console-ui";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { keepPreviousData, skipToken, useQuery } from "@tanstack/react-query";
import { XIcon } from "lucide-react";
import { createElement, useEffect, useMemo, useRef, useState } from "react";
import ReactMarkdown, {
  type Components,
  type ExtraProps,
} from "react-markdown";
import remarkGfm from "remark-gfm";
import { changedLineRanges, type LineRange } from "#client/lib/doc-diff.ts";
import {
  contains,
  contentAnchor,
  contentAnchorToClient,
} from "#client/lib/geometry.ts";
import { MermaidBlock } from "./mermaid-block.tsx";
import { fetchMarkdownDocument } from "./markdown-diff-rows.ts";
import {
  contentFileUrl,
  type AnchorAdapter,
  type ViewerProps,
} from "./types.ts";
import { useAdapterRegistration } from "./use-adapter-registration.ts";

const PROTOCOL = /^[a-z][a-z0-9+.-]*:|^\/\//iu;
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

type HastElement = NonNullable<ExtraProps["node"]>;
type HastChild = HastElement["children"][number];

function overlapsRanges(
  node: ExtraProps["node"],
  ranges: readonly LineRange[],
): boolean {
  const pos = node?.position;
  return (
    pos !== undefined &&
    ranges.some(
      (range) => pos.start.line <= range.end && pos.end.line >= range.start,
    )
  );
}

function withFlashClass(
  existing: string | undefined,
  active: boolean,
): string | undefined {
  if (!active) return existing;
  return existing === undefined || existing === ""
    ? "ar-md-delta-flash"
    : `${existing} ar-md-delta-flash`;
}

function hasMermaidClass(className: unknown): boolean {
  if (typeof className === "string") {
    return className.split(/\s+/u).includes("language-mermaid");
  }
  if (Array.isArray(className)) {
    return className.includes("language-mermaid");
  }
  return false;
}

function extractChildText(node: HastChild): string {
  if (node.type === "text") return node.value;
  if (node.type === "element") {
    return node.children.map((child) => extractChildText(child)).join("");
  }
  return "";
}

function extractMermaidCode(node: ExtraProps["node"]): string | null {
  if (node === undefined) return null;
  for (const child of node.children) {
    if (child.type === "element" && child.tagName === "code") {
      return hasMermaidClass(child.properties.className)
        ? extractChildText(child).replace(/\n$/u, "")
        : null;
    }
  }
  return null;
}

function makeFlashElement<K extends keyof React.JSX.IntrinsicElements>(
  tag: K,
  ranges: readonly LineRange[],
) {
  return function FlashBlock({
    node,
    className,
    ...rest
  }: React.ComponentPropsWithoutRef<K> & ExtraProps): React.JSX.Element {
    const active = overlapsRanges(node, ranges);
    return createElement(tag, {
      ...rest,
      className: withFlashClass(
        typeof className === "string" ? className : undefined,
        active,
      ),
      "data-delta-flash": active ? "true" : undefined,
    });
  };
}

function buildMarkdownComponents({
  documentUrl,
  prefix,
  onViewChange,
  ranges,
}: {
  readonly documentUrl: string | null;
  readonly prefix: string | null;
  readonly onViewChange: () => void;
  readonly ranges: readonly LineRange[];
}): Components {
  return {
    a: ({ href, children }) => {
      if (documentUrl === null || prefix === null) {
        return <span>{children}</span>;
      }
      const target =
        href === undefined ? null : resolveReference(href, documentUrl, prefix);
      return target === null ? (
        <span>{children}</span>
      ) : (
        <a href={target.href} target="_blank" rel="noreferrer noopener">
          {children}
        </a>
      );
    },
    img: ({ src, alt }) => {
      if (documentUrl === null || prefix === null) {
        return <span>{alt ?? "Image"}</span>;
      }
      const target =
        src === undefined ? null : resolveReference(src, documentUrl, prefix);
      if (target === null) return <span>{alt ?? "Image"}</span>;
      // Remote images are links: loading one would tell its host a reviewer is reading.
      return target.kind === "external" ? (
        <a href={target.href} target="_blank" rel="noreferrer noopener">
          {alt === undefined || alt === "" ? target.href : alt}
        </a>
      ) : (
        <img
          src={target.href}
          alt={alt ?? ""}
          loading="lazy"
          referrerPolicy="no-referrer"
          onLoad={onViewChange}
        />
      );
    },
    pre: ({ node, className, children, ...rest }) => {
      const active = overlapsRanges(node, ranges);
      const mermaidCode = extractMermaidCode(node);
      if (mermaidCode !== null) {
        return (
          <MermaidBlock
            code={mermaidCode}
            onRendered={onViewChange}
            deltaFlash={active}
          />
        );
      }
      return (
        <pre
          {...rest}
          className={withFlashClass(className, active)}
          data-delta-flash={active ? "true" : undefined}
        >
          {children}
        </pre>
      );
    },
    p: makeFlashElement("p", ranges),
    h1: makeFlashElement("h1", ranges),
    h2: makeFlashElement("h2", ranges),
    h3: makeFlashElement("h3", ranges),
    h4: makeFlashElement("h4", ranges),
    h5: makeFlashElement("h5", ranges),
    h6: makeFlashElement("h6", ranges),
    li: makeFlashElement("li", ranges),
    blockquote: makeFlashElement("blockquote", ranges),
    table: makeFlashElement("table", ranges),
    hr: makeFlashElement("hr", ranges),
  };
}

/**
 * Where a markdown reference points. An absolute URL is external; a relative
 * one resolves against the document inside the content prefix and is refused
 * when it climbs out of it.
 */
export function resolveReference(
  reference: string,
  documentUrl: string,
  prefix: string,
): { kind: "external"; href: string } | { kind: "local"; href: string } | null {
  if (PROTOCOL.test(reference)) {
    try {
      const url = new URL(reference, "https://invalid.example");
      return url.protocol === "http:" || url.protocol === "https:"
        ? { kind: "external", href: url.href }
        : null;
    } catch {
      return null;
    }
  }
  try {
    const url = new URL(reference, documentUrl);
    return url.href.startsWith(prefix)
      ? { kind: "local", href: url.href }
      : null;
  } catch {
    return null;
  }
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
  const documentUrl = contentFileUrl(version, version.entryPath);
  const prefix = version.contentUrl;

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

  const adapter = useMemo<AnchorAdapter>(
    () => ({
      toAnchor(point) {
        const content = contentRef.current;
        if (content === null) return null;
        const rect = content.getBoundingClientRect();
        return contains(rect, point)
          ? contentAnchor(version.entryPath, rect, point)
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
    [version.entryPath],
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
  }, [onViewChange, text]);

  const components = useMemo<Components>(
    () =>
      buildMarkdownComponents({
        documentUrl,
        prefix,
        onViewChange,
        ranges: flash?.ranges ?? [],
      }),
    [documentUrl, prefix, onViewChange, flash],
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
    <>
      <div
        className="ar-md-scroll"
        ref={scrollRef}
        onScroll={onViewChange}
        data-testid="markdown-scroll"
      >
        {markdown.status === "degraded" && (
          <Banner severity="warning" role="status">
            Showing the last available document. The refresh failed.
          </Banner>
        )}
        <article
          className="ar-md"
          ref={contentRef}
          aria-label={artifact.title}
          data-commenting={review?.commentMode === true}
        >
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
            {markdown.data}
          </ReactMarkdown>
        </article>
      </div>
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
    </>
  );
}
