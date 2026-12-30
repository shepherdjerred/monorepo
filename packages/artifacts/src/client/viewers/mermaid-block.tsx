import { State } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import {
  CheckIcon,
  Code2Icon,
  CopyIcon,
  Maximize2Icon,
  TriangleAlertIcon,
} from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";
import {
  editorialMermaidConfig,
  mermaidErrorHint,
} from "#domain/mermaid-theme.ts";
import { themeStore } from "#client/shell/theme.ts";
import { CodeBlock } from "./code-block.tsx";
import { parseSafeSvg } from "./diagram-lightbox.tsx";

export type MermaidBlockProps = {
  readonly code: string;
  readonly onRendered?: (() => void) | undefined;
  readonly onZoom?: ((svgHtml: string) => void) | undefined;
  readonly commentMode?: boolean | undefined;
  readonly deltaFlash?: boolean | undefined;
};

type RenderState =
  | { readonly status: "idle" }
  | { readonly status: "ready"; readonly svg: string }
  | { readonly status: "error"; readonly message: string };

const COPY_FEEDBACK_MS = 2000;

/**
 * Serialize mermaid initialize+render calls so concurrent blocks on the same
 * page do not race over mermaid's shared configuration.
 */
let renderQueue: Promise<void> = Promise.resolve();
let renderSeq = 0;

function enqueueRender(task: () => Promise<void>): Promise<void> {
  const previous = renderQueue;
  const run = async (): Promise<void> => {
    try {
      await previous;
    } catch {
      // Previous render error should not block subsequent diagrams.
    }
    await task();
  };
  const next = run();
  renderQueue = next;
  return next;
}

function errorMessage(error: unknown): string {
  return error instanceof Error && error.message !== ""
    ? error.message
    : "Failed to render Mermaid diagram.";
}

function cleanupOrphanMermaidNode(uniqueId: string): void {
  document.querySelector(`#${CSS.escape(`d${uniqueId}`)}`)?.remove();
}

function MermaidToolbar({
  copied,
  showSource,
  svg,
  onToggleSource,
  onCopy,
  onZoom,
}: {
  readonly copied: boolean;
  readonly showSource: boolean;
  readonly svg: string | null;
  readonly onToggleSource: () => void;
  readonly onCopy: () => void;
  readonly onZoom?: ((svgHtml: string) => void) | undefined;
}): React.JSX.Element {
  return (
    <div className="ar-md-mermaid-tools">
      <span className="ar-code-status" role="status">
        {copied ? "Copied" : ""}
      </span>
      <button
        type="button"
        className="ar-md-tool-btn"
        aria-pressed={showSource}
        onClick={(event) => {
          event.stopPropagation();
          onToggleSource();
        }}
      >
        <Code2Icon aria-hidden="true" size={13} />
        <span>{showSource ? "Diagram" : "Source"}</span>
      </button>
      <button
        type="button"
        className="ar-md-tool-btn"
        aria-label="Copy Mermaid source"
        onClick={(event) => {
          event.stopPropagation();
          onCopy();
        }}
      >
        {copied ? (
          <CheckIcon aria-hidden="true" size={13} />
        ) : (
          <CopyIcon aria-hidden="true" size={13} />
        )}
        <span>{copied ? "Copied" : "Copy"}</span>
      </button>
      {svg !== null && onZoom !== undefined ? (
        <button
          type="button"
          className="ar-md-tool-btn"
          aria-label="Expand and zoom diagram"
          data-testid="mermaid-zoom-btn"
          onClick={(event) => {
            event.stopPropagation();
            onZoom(svg);
          }}
        >
          <Maximize2Icon aria-hidden="true" size={13} />
          <span>Zoom</span>
        </button>
      ) : null}
    </div>
  );
}

function resolveErrorText(
  isEmpty: boolean,
  isQueryError: boolean,
  queryError: unknown,
  state: RenderState,
): string | null {
  if (isEmpty) return "Empty Mermaid diagram block.";
  if (isQueryError) return errorMessage(queryError);
  return state.status === "error" ? state.message : null;
}

export function MermaidBlock({
  code,
  onRendered,
  onZoom,
  commentMode = false,
  deltaFlash = false,
}: MermaidBlockProps): React.JSX.Element {
  const reactId = useId();
  const containerRef = useRef<HTMLElement | null>(null);
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );

  const [showSource, setShowSource] = useState(false);
  const [copied, setCopied] = useState(false);

  const resolvedTheme = themeStore.useResolvedTheme();
  const isDark = resolvedTheme === "dark";
  const isEmpty = code.trim() === "";

  const mermaidQuery = useQuery({
    queryKey: ["artifacts:mermaid"],
    queryFn: async () => {
      const mod = await import("mermaid");
      return mod.default;
    },
    staleTime: Infinity,
  });

  const [state, setState] = useState<RenderState>({ status: "idle" });

  useEffect(() => {
    const mermaid = mermaidQuery.data;
    if (isEmpty || mermaid === undefined) return;

    const controller = new AbortController();
    const isAborted = (): boolean => controller.signal.aborted;
    const baseId = reactId.replaceAll(/[^\w-]/gu, "");
    renderSeq += 1;
    const uniqueId = `ar-mmd-${baseId}-${String(renderSeq)}`;

    void enqueueRender(async () => {
      if (isAborted()) return;
      try {
        mermaid.initialize(editorialMermaidConfig(isDark));
        const { svg } = await mermaid.render(uniqueId, code);
        if (isAborted()) return;
        if (parseSafeSvg(svg) === null) {
          setState({
            status: "error",
            message: "Mermaid produced empty SVG output.",
          });
        } else {
          setState({ status: "ready", svg });
        }
      } catch (error) {
        if (!isAborted()) {
          setState({ status: "error", message: errorMessage(error) });
        }
      } finally {
        cleanupOrphanMermaidNode(uniqueId);
      }
    });

    return () => {
      controller.abort();
    };
  }, [mermaidQuery.data, code, isDark, isEmpty, reactId]);

  useEffect(() => {
    const container = containerRef.current;
    if (showSource || container === null || state.status !== "ready") return;

    const svgEl = parseSafeSvg(state.svg);
    if (svgEl === null) {
      container.textContent = "";
    } else {
      container.replaceChildren(document.importNode(svgEl, true));
    }
    onRenderedRef.current?.();
  }, [state, showSource]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== undefined) {
        globalThis.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  async function handleCopy(): Promise<void> {
    if (copyTimerRef.current !== undefined) {
      globalThis.clearTimeout(copyTimerRef.current);
    }
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
      copyTimerRef.current = globalThis.setTimeout(() => {
        setCopied(false);
      }, COPY_FEEDBACK_MS);
    } catch {
      setCopied(false);
    }
  }

  const flashProps = deltaFlash
    ? { "data-delta-flash": "true" as const }
    : undefined;
  const flashClass = deltaFlash ? " ar-md-delta-flash" : "";

  const errorText = resolveErrorText(
    isEmpty,
    mermaidQuery.isError,
    mermaidQuery.error,
    state,
  );

  if (errorText !== null) {
    const hint = mermaidErrorHint(errorText, code);
    return (
      <div
        className={`ar-md-mermaid-error${flashClass}`}
        data-testid="markdown-mermaid-error"
        {...flashProps}
      >
        <div className="ar-md-mermaid-error-head" role="alert">
          <TriangleAlertIcon aria-hidden="true" size={15} />
          <span>{errorText}</span>
        </div>
        {hint === null ? null : <p className="ar-md-mermaid-hint">{hint}</p>}
        <CodeBlock code={code} language="mermaid" showLineNumbers />
      </div>
    );
  }

  const readySvg = state.status === "ready" ? state.svg : null;
  const canZoom = !showSource && readySvg !== null && onZoom !== undefined;
  const isZoomable = canZoom && !commentMode;

  return (
    <figure
      className={`ar-md-mermaid${flashClass}`}
      data-testid="markdown-mermaid-figure"
      data-zoomable={isZoomable}
      {...flashProps}
    >
      <MermaidToolbar
        copied={copied}
        showSource={showSource}
        svg={readySvg}
        onToggleSource={() => {
          setShowSource((current) => !current);
        }}
        onCopy={() => {
          void handleCopy();
        }}
        onZoom={onZoom}
      />

      {showSource ? (
        <div className="ar-md-mermaid-source">
          <CodeBlock code={code} language="mermaid" showLineNumbers />
        </div>
      ) : readySvg === null ? (
        <State kind="loading">Rendering diagram…</State>
      ) : isZoomable ? (
        <button
          type="button"
          className="ar-md-mermaid-surface"
          data-testid="markdown-mermaid"
          aria-label="Zoom Mermaid diagram"
          ref={(element) => {
            containerRef.current = element;
          }}
          onClick={() => {
            onZoom(readySvg);
          }}
        />
      ) : (
        <div
          className="ar-md-mermaid-surface"
          data-testid="markdown-mermaid"
          ref={(element) => {
            containerRef.current = element;
          }}
        />
      )}
    </figure>
  );
}
