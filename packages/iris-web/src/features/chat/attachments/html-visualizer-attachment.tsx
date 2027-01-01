import type { FilePart } from "@shepherdjerred/iris-protocol/messages";
import {
  AlertTriangle,
  Download,
  Maximize2,
  PanelRightOpen,
  RotateCw,
  Sparkles,
  X,
} from "lucide-react";
import {
  useCallback,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { z } from "zod";
import { useModalDialogSync } from "#src/features/mobile/mobile-hooks.ts";
import {
  closeAnimatedDialog,
  DIALOG_LIGHT_DISMISS_ATTRS,
} from "#src/features/shell/menu-hooks.tsx";
import {
  useWorkbench,
  type HtmlArtifactRevision,
} from "#src/features/workbench/workbench-context.tsx";
import { useThemePreference } from "#src/sync/theme.ts";
import {
  attachmentDownloadUrl,
  htmlPreviewUrl,
  type HtmlPreviewTheme,
} from "#src/sync/uploads.ts";

const MIN_FRAME_HEIGHT = 260;
const MAX_FRAME_HEIGHT = 900;
const DEFAULT_FRAME_HEIGHT = 520;
const FRAME_LOAD_TIMEOUT_MS = 12_000;

type FrameStatus = "loading" | "loaded" | "error";

const ResizeMessageSchema = z.object({
  type: z.literal("iris-preview:resize"),
  height: z.number(),
});

function parseResizeMessage(data: unknown): number | null {
  const parsed = ResizeMessageSchema.safeParse(data);
  if (!parsed.success) return null;
  return Math.max(
    MIN_FRAME_HEIGHT,
    Math.min(MAX_FRAME_HEIGHT, Math.ceil(parsed.data.height)),
  );
}

function queryColorSchemeMeta(): HTMLMetaElement | null {
  return typeof document === "undefined"
    ? null
    : document.querySelector<HTMLMetaElement>('meta[name="color-scheme"]');
}

function readMetaScheme(): HtmlPreviewTheme | null {
  const val = queryColorSchemeMeta()?.content.trim();
  return val === "dark" || val === "light" ? val : null;
}

const getNullScheme = (): HtmlPreviewTheme | null => null;
const noop = () => {
  /* MutationObserver unavailable */
};

function subscribeMetaScheme(onStoreChange: () => void): () => void {
  const meta = queryColorSchemeMeta();
  if (meta === null || typeof MutationObserver !== "function") return noop;
  const observer = new MutationObserver(onStoreChange);
  observer.observe(meta, { attributes: true, attributeFilter: ["content"] });
  return () => {
    observer.disconnect();
  };
}

function useResolvedTheme(): HtmlPreviewTheme {
  const { systemScheme } = useThemePreference();
  return (
    useSyncExternalStore(subscribeMetaScheme, readMetaScheme, getNullScheme) ??
    systemScheme
  );
}

function postThemeToIframe(
  iframe: HTMLIFrameElement | null,
  theme: HtmlPreviewTheme,
): void {
  try {
    iframe?.contentWindow?.postMessage({ type: "iris-theme", theme }, "*");
  } catch (error: unknown) {
    console.warn("[iris] Could not post theme to HTML preview iframe:", error);
  }
}

type FrameEntry = { readonly key: string; readonly status: FrameStatus };

function useFrameLoadStatus(frameKey: string) {
  const [entry, setEntry] = useState<FrameEntry>({
    key: frameKey,
    status: "loading",
  });
  const status: FrameStatus = entry.key === frameKey ? entry.status : "loading";

  const stageRef = useCallback(
    (stage: HTMLDivElement | null) => {
      if (stage === null || status !== "loading") return;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const armTimeout = () => {
        timer ??= setTimeout(() => {
          setEntry((prev) =>
            prev.key === frameKey && prev.status === "loaded"
              ? prev
              : { key: frameKey, status: "error" },
          );
        }, FRAME_LOAD_TIMEOUT_MS);
      };
      let observer: IntersectionObserver | null = null;
      if (typeof IntersectionObserver === "function") {
        observer = new IntersectionObserver(
          (items) => {
            if (!items.some((item) => item.isIntersecting)) return;
            armTimeout();
            observer?.disconnect();
          },
          { rootMargin: "300px" },
        );
        observer.observe(stage);
      } else {
        armTimeout();
      }
      return () => {
        observer?.disconnect();
        if (timer !== null) clearTimeout(timer);
      };
    },
    [frameKey, status],
  );

  return {
    stageRef,
    status,
    setStatus: (next: FrameStatus) => {
      setEntry({ key: frameKey, status: next });
    },
  };
}

function HtmlPreviewOverlay(props: {
  readonly status: FrameStatus;
  readonly onReload: () => void;
}) {
  if (props.status === "loaded") return null;
  if (props.status === "error") {
    return (
      <div
        className="iris-html-preview-overlay iris-html-preview-error"
        role="alert"
      >
        <AlertTriangle size={20} aria-hidden="true" />
        <p className="iris-html-preview-error-text">
          Couldn&apos;t load visualization preview.
        </p>
        <button
          type="button"
          className="iris-ui-btn iris-html-preview-retry-btn"
          onClick={props.onReload}
        >
          <RotateCw size={13} aria-hidden="true" />
          <span>Reload preview</span>
        </button>
      </div>
    );
  }
  return (
    <div
      className="iris-html-preview-overlay iris-html-preview-skeleton iris-chat-skeleton"
      aria-hidden="true"
    >
      <div className="iris-html-preview-skeleton-inner">
        <span className="iris-chat-skeleton-bar iris-html-preview-sk-title" />
        <span className="iris-chat-skeleton-bar iris-html-preview-sk-canvas" />
        <div className="iris-html-preview-sk-row">
          <span className="iris-chat-skeleton-bar iris-html-preview-sk-pill" />
          <span className="iris-chat-skeleton-bar iris-html-preview-sk-pill" />
        </div>
      </div>
    </div>
  );
}

function HtmlPreviewDialog(props: {
  readonly labelText: string;
  readonly previewSrc: string;
  readonly resolvedTheme: HtmlPreviewTheme;
  readonly onClose: () => void;
}) {
  const dialogTitleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  useModalDialogSync(dialogRef, true);

  const syncIframeTheme = useCallback(
    (iframe: HTMLIFrameElement | null) => {
      if (iframe !== null) postThemeToIframe(iframe, props.resolvedTheme);
    },
    [props.resolvedTheme],
  );

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={dialogTitleId}
      className="iris-html-preview-dialog"
      {...DIALOG_LIGHT_DISMISS_ATTRS}
      onClose={() => {
        if (dialogRef.current !== null) dialogRef.current.returnValue = "";
        props.onClose();
      }}
    >
      <div className="iris-ui-expand-header">
        <h1 id={dialogTitleId} className="iris-ui-expand-title">
          {props.labelText}
        </h1>
        <button
          type="button"
          autoFocus
          className="iris-ui-util-btn"
          aria-label="Close expanded visualization"
          onClick={() => {
            closeAnimatedDialog(dialogRef.current);
          }}
        >
          <X size={15} aria-hidden="true" />
        </button>
      </div>
      <iframe
        ref={syncIframeTheme}
        src={props.previewSrc}
        title={`${props.labelText} (expanded)`}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        className="iris-html-preview-dialog-frame"
        onLoad={(event) => {
          postThemeToIframe(event.currentTarget, props.resolvedTheme);
        }}
      />
    </dialog>
  );
}

export function HtmlVisualizerAttachment(props: {
  readonly sessionId: string;
  readonly part: FilePart;
  readonly sizeLabel: string;
  readonly htmlRevisions?: readonly HtmlArtifactRevision[] | undefined;
}) {
  const { sessionId, part, sizeLabel, htmlRevisions } = props;
  const titleId = useId();
  const { openWorkbench } = useWorkbench();
  const resolvedTheme = useResolvedTheme();
  const [reloadKey, setReloadKey] = useState(0);
  const [frameHeight, setFrameHeight] = useState(DEFAULT_FRAME_HEIGHT);
  const [expanded, setExpanded] = useState(false);

  const previewSrc = htmlPreviewUrl(sessionId, part.blobRef, resolvedTheme);
  const frameLoad = useFrameLoadStatus(`${previewSrc}#${String(reloadKey)}`);
  const downloadHref = attachmentDownloadUrl(
    sessionId,
    part.blobRef,
    part.name,
  );
  const labelText = part.caption ?? part.name;
  const frameStyle = { height: `${String(frameHeight)}px` };
  const handleReload = () => {
    setReloadKey((k) => k + 1);
  };

  const bindIframeRef = useCallback(
    (iframe: HTMLIFrameElement | null) => {
      if (iframe === null) return;
      postThemeToIframe(iframe, resolvedTheme);
      const onMessage = (event: MessageEvent<unknown>) => {
        // Sandboxed opaque iframes have event.origin === "null"; validate identity via event.source.
        if (event.source !== iframe.contentWindow) return;
        const nextHeight = parseResizeMessage(event.data);
        if (nextHeight !== null) setFrameHeight(nextHeight);
      };
      globalThis.addEventListener("message", onMessage);
      return () => {
        globalThis.removeEventListener("message", onMessage);
      };
    },
    [resolvedTheme],
  );

  return (
    <figure className="iris-html-preview" aria-labelledby={titleId}>
      <figcaption id={titleId} className="iris-html-preview-header">
        <div className="iris-html-preview-meta">
          <Sparkles size={14} aria-hidden="true" />
          <span className="iris-html-preview-title">{labelText}</span>
          <span className="iris-html-preview-size">{sizeLabel}</span>
        </div>
        <div className="iris-html-preview-actions">
          <button
            type="button"
            className="iris-ui-util-btn"
            data-iris-tooltip="Open in side panel"
            aria-label="Open in side panel"
            onClick={() => {
              openWorkbench({
                kind: "html_preview",
                sessionId,
                part,
                title: labelText,
                ...(htmlRevisions === undefined
                  ? {}
                  : { revisions: htmlRevisions }),
              });
            }}
          >
            <PanelRightOpen size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="iris-ui-util-btn"
            data-iris-tooltip="Reload visualization"
            aria-label="Reload visualization"
            onClick={handleReload}
          >
            <RotateCw size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="iris-ui-util-btn"
            data-iris-tooltip="Expand full screen"
            aria-label="Expand full screen"
            onClick={() => {
              setExpanded(true);
            }}
          >
            <Maximize2 size={13} aria-hidden="true" />
          </button>
          <a
            href={downloadHref}
            download={part.name}
            className="iris-ui-util-btn"
            data-iris-tooltip={`Download ${part.name}`}
            aria-label={`Download ${part.name}`}
          >
            <Download size={13} aria-hidden="true" />
          </a>
        </div>
      </figcaption>
      <div
        ref={frameLoad.stageRef}
        className="iris-html-preview-stage"
        aria-busy={frameLoad.status === "loading"}
        style={frameStyle}
      >
        <iframe
          ref={bindIframeRef}
          key={reloadKey}
          src={previewSrc}
          title={labelText}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          loading="lazy"
          className="iris-html-preview-frame"
          data-loaded={frameLoad.status === "loaded" ? "true" : "false"}
          style={frameStyle}
          onLoad={(event) => {
            frameLoad.setStatus("loaded");
            postThemeToIframe(event.currentTarget, resolvedTheme);
          }}
          onError={() => {
            frameLoad.setStatus("error");
          }}
        />
        <HtmlPreviewOverlay status={frameLoad.status} onReload={handleReload} />
      </div>
      {expanded ? (
        <HtmlPreviewDialog
          labelText={labelText}
          previewSrc={previewSrc}
          resolvedTheme={resolvedTheme}
          onClose={() => {
            setExpanded(false);
          }}
        />
      ) : null}
    </figure>
  );
}
