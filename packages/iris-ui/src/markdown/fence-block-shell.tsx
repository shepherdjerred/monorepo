import { AlertTriangle, Code2 } from "lucide-react";
import { useState, type ReactNode } from "react";
import { HighlightedCode } from "#src/markdown/highlighted-code.tsx";

type FenceParseResult<TSpec> =
  | { readonly ok: true; readonly spec: TSpec }
  | { readonly ok: false; readonly error: string };

export function FenceBlockShell<
  TSpec extends { readonly title?: string | undefined },
>({
  kindLabel,
  code,
  streaming,
  parsed,
  fallbackError,
  specTooltip,
  renderVisual,
}: {
  readonly kindLabel: string;
  readonly code: string;
  readonly streaming: boolean;
  readonly parsed: FenceParseResult<TSpec> | null;
  readonly fallbackError: string;
  readonly specTooltip: string;
  readonly renderVisual: (spec: TSpec, extraAction: ReactNode) => ReactNode;
}): ReactNode {
  const [showSource, setShowSource] = useState(false);

  if (streaming) {
    return (
      <figure className="iris-mermaid-card">
        <div className="iris-mermaid-header">
          <span className="iris-mermaid-label">
            {kindLabel}{" "}
            <span className="iris-mermaid-streaming">· Streaming…</span>
          </span>
        </div>
        <HighlightedCode
          code={code}
          language="json"
          className="iris-tool-pre iris-mermaid-source"
        />
      </figure>
    );
  }

  if (parsed === null || !parsed.ok) {
    return (
      <figure className="iris-mermaid-card">
        <div className="iris-mermaid-header">
          <span className="iris-mermaid-label">{kindLabel}</span>
        </div>
        <div className="iris-mermaid-error-wrap">
          <div className="iris-mermaid-error" role="alert">
            <AlertTriangle size={14} aria-hidden="true" />
            <span>{parsed?.error ?? fallbackError}</span>
          </div>
          <HighlightedCode
            code={code}
            language="json"
            className="iris-tool-pre iris-mermaid-source"
          />
        </div>
      </figure>
    );
  }

  if (showSource) {
    return (
      <figure className="iris-mermaid-card">
        <div className="iris-mermaid-header">
          <span className="iris-mermaid-label">
            {parsed.spec.title ?? kindLabel} · JSON
          </span>
          <button
            type="button"
            className="iris-table-action-btn"
            aria-pressed="true"
            onClick={() => {
              setShowSource(false);
            }}
          >
            <Code2 size={13} aria-hidden="true" />
            <span>{kindLabel}</span>
          </button>
        </div>
        <HighlightedCode
          code={code}
          language="json"
          className="iris-tool-pre iris-mermaid-source"
        />
      </figure>
    );
  }

  return renderVisual(
    parsed.spec,
    <button
      type="button"
      className="iris-table-action-btn"
      aria-pressed="false"
      data-iris-tooltip={specTooltip}
      onClick={() => {
        setShowSource(true);
      }}
    >
      <Code2 size={13} aria-hidden="true" />
      <span>Spec</span>
    </button>,
  );
}
