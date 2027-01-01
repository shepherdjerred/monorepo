import { useQuery } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  Code2,
  Copy,
  Download,
  Maximize2,
} from "lucide-react";
import type mermaidApi from "mermaid";
import {
  useCallback,
  useId,
  useRef,
  useState,
  type ReactNode,
  type RefCallback,
} from "react";
import { DiagramLightbox } from "#src/markdown/diagram-lightbox.tsx";
import { useDocumentDarkMode } from "#src/markdown/dialog-utils.ts";
import { HighlightedCode } from "#src/markdown/highlighted-code.tsx";
import {
  buildIrisMermaidConfig,
  diagnoseMermaidError,
  sanitizeDiagramSvg,
} from "#src/markdown/mermaid-theme.ts";

type MermaidRuntime = typeof mermaidApi;

type MermaidRenderState =
  | { readonly status: "idle" }
  | { readonly status: "ready"; readonly svg: string }
  | { readonly status: "error"; readonly message: string };

let mermaidQueue: Promise<void> = Promise.resolve();
let mermaidCounter = 0;

function serializeMermaidRender(
  task: () => Promise<void>,
  onError: (error: unknown) => void,
): Promise<void> {
  const prev = mermaidQueue;
  const next = (async () => {
    await prev;
    try {
      await task();
    } catch (error) {
      onError(error);
    }
  })();
  mermaidQueue = next;
  return next;
}

async function renderMermaidSvg(
  mermaid: MermaidRuntime,
  renderId: string,
  code: string,
  isDark: boolean,
): Promise<MermaidRenderState> {
  try {
    mermaid.initialize(buildIrisMermaidConfig(isDark));
    const { svg } = await mermaid.render(renderId, code);
    return sanitizeDiagramSvg(svg) === null
      ? { status: "error", message: "Mermaid produced empty SVG output." }
      : { status: "ready", svg };
  } finally {
    document.querySelector(`#${CSS.escape(`d${renderId}`)}`)?.remove();
  }
}

function downloadSvgMarkup(svg: string, title: string): void {
  const slug = title
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-|-$/gu, "");
  const blob = new Blob([svg], { type: "image/svg+xml;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `${slug || "diagram"}.svg`;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => {
    URL.revokeObjectURL(url);
  }, 0);
}

function resolveMermaidError(
  trimmed: string,
  queryFailed: boolean,
  renderState: MermaidRenderState,
): string | null {
  if (trimmed === "") return "Empty Mermaid diagram block.";
  if (queryFailed) return "Could not load Mermaid renderer.";
  return renderState.status === "error" ? renderState.message : null;
}

function MermaidHeaderBar({
  headerRef,
  streaming,
  showSource,
  copied,
  readySvg,
  title,
  onToggleSource,
  onCopy,
  onZoom,
}: {
  readonly headerRef: RefCallback<HTMLDivElement>;
  readonly streaming: boolean;
  readonly showSource: boolean;
  readonly copied: boolean;
  readonly readySvg: string | null;
  readonly title: string;
  readonly onToggleSource: () => void;
  readonly onCopy: () => void;
  readonly onZoom: () => void;
}): ReactNode {
  return (
    <div ref={headerRef} className="iris-mermaid-header">
      <span className="iris-mermaid-label">
        Mermaid
        {streaming ? (
          <span className="iris-mermaid-streaming"> · Streaming…</span>
        ) : null}
      </span>
      <div className="iris-mermaid-actions">
        <button
          type="button"
          className="iris-table-action-btn"
          aria-pressed={showSource}
          data-iris-tooltip={showSource ? "Show diagram" : "Show source"}
          onClick={onToggleSource}
        >
          <Code2 size={13} aria-hidden="true" />
          <span>{showSource ? "Diagram" : "Source"}</span>
        </button>
        <button
          type="button"
          className="iris-table-action-btn"
          aria-label={copied ? "Copied Mermaid source" : "Copy Mermaid source"}
          data-iris-tooltip={copied ? "Copied" : "Copy Mermaid source"}
          onClick={onCopy}
        >
          {copied ? (
            <Check size={13} aria-hidden="true" />
          ) : (
            <Copy size={13} aria-hidden="true" />
          )}
          <span>{copied ? "Copied" : "Copy"}</span>
        </button>
        {readySvg === null ? null : (
          <>
            <button
              type="button"
              className="iris-table-action-btn"
              aria-label="Download diagram SVG"
              data-iris-tooltip="Download SVG"
              onClick={() => {
                downloadSvgMarkup(readySvg, title);
              }}
            >
              <Download size={13} aria-hidden="true" />
              <span>SVG</span>
            </button>
            <button
              type="button"
              className="iris-table-action-btn"
              aria-label="Expand and zoom diagram"
              data-iris-tooltip="Zoom & pan diagram"
              onClick={onZoom}
            >
              <Maximize2 size={13} aria-hidden="true" />
              <span>Zoom</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function MermaidBody({
  streaming,
  showSource,
  code,
  errorText,
  errorHint,
  readySvg,
  mountRef,
}: {
  readonly streaming: boolean;
  readonly showSource: boolean;
  readonly code: string;
  readonly errorText: string | null;
  readonly errorHint: string | null;
  readonly readySvg: string | null;
  readonly mountRef: RefCallback<HTMLDivElement>;
}): ReactNode {
  if (streaming || showSource) {
    return (
      <HighlightedCode
        code={code}
        language="mermaid"
        className="iris-tool-pre iris-mermaid-source"
      />
    );
  }
  if (errorText === null) {
    if (readySvg === null) {
      return (
        <div className="iris-mermaid-loading" role="status">
          Rendering diagram…
        </div>
      );
    }
    return (
      <div className="iris-mermaid-stage">
        <div ref={mountRef} className="iris-mermaid-svg-host" />
      </div>
    );
  }
  return (
    <div className="iris-mermaid-error-wrap">
      <div className="iris-mermaid-error" role="alert">
        <AlertTriangle size={14} aria-hidden="true" />
        <div>
          <div>{errorText}</div>
          {errorHint === null ? null : (
            <div className="iris-mermaid-error-hint">{errorHint}</div>
          )}
        </div>
      </div>
      <HighlightedCode
        code={code}
        language="mermaid"
        className="iris-tool-pre iris-mermaid-source"
      />
    </div>
  );
}

export function MermaidBlock({
  code,
  streaming = false,
  title = "Mermaid diagram",
}: {
  readonly code: string;
  readonly streaming?: boolean;
  readonly title?: string;
}): ReactNode {
  const reactId = useId();
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);
  const [lightboxOpen, setLightboxOpen] = useState(false);
  const [renderState, setRenderState] = useState<MermaidRenderState>({
    status: "idle",
  });

  const isDark = useDocumentDarkMode();
  const trimmed = code.trim();

  const mermaidQuery = useQuery({
    queryKey: ["iris-ui", "mermaid-runtime"],
    queryFn: async () => {
      const mod = await import("mermaid");
      return mod.default;
    },
    enabled: !streaming && trimmed !== "",
    staleTime: Number.POSITIVE_INFINITY,
  });

  const readySvg = renderState.status === "ready" ? renderState.svg : null;

  const figureRef = useCallback(
    (el: HTMLElement | null) => {
      const mermaid = mermaidQuery.data;
      if (el === null || streaming || trimmed === "" || mermaid === undefined) {
        return;
      }

      const controller = new AbortController();
      const isAborted = () => controller.signal.aborted;
      const safePrefix = reactId.replaceAll(/[^\w-]/gu, "");
      mermaidCounter += 1;
      const renderId = `iris-mmd-${safePrefix}-${String(mermaidCounter)}`;

      void serializeMermaidRender(
        async () => {
          if (isAborted()) return;
          const next = await renderMermaidSvg(mermaid, renderId, code, isDark);
          if (!isAborted()) setRenderState(next);
        },
        (error) => {
          if (isAborted()) return;
          const message =
            error instanceof Error && error.message !== ""
              ? error.message
              : "Could not render Mermaid diagram.";
          setRenderState({ status: "error", message });
        },
      );

      return () => {
        controller.abort();
      };
    },
    [mermaidQuery.data, code, trimmed, isDark, streaming, reactId],
  );

  const svgHostRef = useCallback(
    (host: HTMLDivElement | null) => {
      if (host === null || readySvg === null) return;
      const svg = sanitizeDiagramSvg(readySvg);
      if (svg === null) host.textContent = "";
      else host.replaceChildren(document.importNode(svg, true));
      return () => {
        host.textContent = "";
      };
    },
    [readySvg],
  );

  const headerRef = useCallback((el: HTMLDivElement | null) => {
    if (el === null) return;
    return () => {
      if (copyTimerRef.current !== null) {
        clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const handleCopy = async () => {
    if (copyTimerRef.current !== null) clearTimeout(copyTimerRef.current);
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      copyTimerRef.current = setTimeout(() => {
        setCopied(false);
        copyTimerRef.current = null;
      }, 1500);
    } catch {
      setCopied(false);
    }
  };

  const errorText = resolveMermaidError(
    trimmed,
    mermaidQuery.isError,
    renderState,
  );
  const errorHint =
    errorText === null ? null : diagnoseMermaidError(errorText, code);

  return (
    <figure ref={figureRef} className="iris-mermaid-card">
      <MermaidHeaderBar
        headerRef={headerRef}
        streaming={streaming}
        showSource={showSource}
        copied={copied}
        readySvg={readySvg}
        title={title}
        onToggleSource={() => {
          setShowSource((prev) => !prev);
        }}
        onCopy={() => {
          void handleCopy();
        }}
        onZoom={() => {
          setLightboxOpen(true);
        }}
      />
      <MermaidBody
        streaming={streaming}
        showSource={showSource}
        code={code}
        errorText={errorText}
        errorHint={errorHint}
        readySvg={readySvg}
        mountRef={svgHostRef}
      />
      <DiagramLightbox
        payload={
          lightboxOpen && readySvg !== null
            ? { kind: "svg", markup: readySvg, title }
            : null
        }
        onClose={() => {
          setLightboxOpen(false);
        }}
      />
    </figure>
  );
}
