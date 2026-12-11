import { State } from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { useEffect, useId, useRef, useState } from "react";
import { themeStore } from "#client/shell/theme.ts";

export type MermaidBlockProps = {
  readonly code: string;
  readonly onRendered?: (() => void) | undefined;
  readonly deltaFlash?: boolean | undefined;
};

type RenderState =
  | { readonly status: "idle" }
  | { readonly status: "ready"; readonly svg: string }
  | { readonly status: "error"; readonly message: string };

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

export function MermaidBlock({
  code,
  onRendered,
  deltaFlash = false,
}: MermaidBlockProps): React.JSX.Element {
  const reactId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;

  const resolvedTheme = themeStore.useResolvedTheme();
  const isDark = resolvedTheme === "dark";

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
    if (mermaid === undefined) return;

    const controller = new AbortController();
    const isAborted = (): boolean => controller.signal.aborted;
    const baseId = reactId.replaceAll(/[^\w-]/gu, "");
    renderSeq += 1;
    const uniqueId = `ar-mmd-${baseId}-${String(renderSeq)}`;

    void enqueueRender(async () => {
      if (isAborted()) return;
      try {
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: "strict",
          theme: isDark ? "dark" : "default",
        });
        const { svg } = await mermaid.render(uniqueId, code);
        if (!isAborted()) {
          setState({ status: "ready", svg });
        }
      } catch (error) {
        if (!isAborted()) {
          setState({ status: "error", message: errorMessage(error) });
        }
      }
    });

    return () => {
      controller.abort();
    };
  }, [mermaidQuery.data, code, isDark, reactId]);

  useEffect(() => {
    const container = containerRef.current;
    if (container === null || state.status !== "ready") return;

    const parsed = new DOMParser().parseFromString(state.svg, "image/svg+xml");
    const svgEl = parsed.documentElement;
    if (svgEl.nodeName.toLowerCase() === "svg") {
      container.replaceChildren(document.importNode(svgEl, true));
    } else {
      container.textContent = "";
    }
    onRenderedRef.current?.();
  }, [state]);

  const flashProps = deltaFlash
    ? { "data-delta-flash": "true" as const }
    : undefined;
  const flashClass = deltaFlash ? " ar-md-delta-flash" : "";

  if (mermaidQuery.isError) {
    return (
      <div className={`ar-md-mermaid-error${flashClass}`} {...flashProps}>
        <p role="alert">{errorMessage(mermaidQuery.error)}</p>
        <pre>
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className={`ar-md-mermaid-error${flashClass}`} {...flashProps}>
        <p role="alert">{state.message}</p>
        <pre>
          <code>{code}</code>
        </pre>
      </div>
    );
  }

  return (
    <div
      className={`ar-md-mermaid${flashClass}`}
      data-testid="markdown-mermaid"
      {...flashProps}
    >
      {state.status === "idle" ? (
        <State kind="loading">Rendering diagram…</State>
      ) : (
        <div ref={containerRef} />
      )}
    </div>
  );
}
