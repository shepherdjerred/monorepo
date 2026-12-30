import { Check, Copy, WrapText } from "lucide-react";
import type { ReactNode } from "react";
import type { CodeLine } from "#src/markdown/shiki-highlight.ts";

export function CodeBlockChrome({
  language,
  lines,
  copied,
  wrapped,
  onToggleWrap,
  onCopy,
}: {
  readonly language: string | undefined;
  readonly lines: readonly CodeLine[];
  readonly copied: boolean;
  readonly wrapped: boolean;
  readonly onToggleWrap: () => void;
  readonly onCopy: () => void;
}): ReactNode {
  return (
    <div className="iris-code-block">
      <div className="iris-code-head-sticky">
        <div className="iris-code-header">
          <span className="iris-code-lang">{language ?? "text"}</span>
          <div className="iris-code-actions">
            <button
              type="button"
              className="iris-icon-btn"
              title={wrapped ? "Disable line wrap" : "Enable line wrap"}
              aria-label={wrapped ? "Disable line wrap" : "Enable line wrap"}
              aria-pressed={wrapped}
              onClick={onToggleWrap}
            >
              <WrapText size={14} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="iris-icon-btn iris-code-copy-btn"
              data-copied={copied ? "true" : undefined}
              title={copied ? "Copied to clipboard" : "Copy code"}
              aria-label={copied ? "Copied code" : "Copy code"}
              onClick={onCopy}
            >
              {copied ? (
                <Check size={14} aria-hidden="true" />
              ) : (
                <Copy size={14} aria-hidden="true" />
              )}
              <span>{copied ? "Copied" : "Copy"}</span>
            </button>
          </div>
        </div>
      </div>
      <div
        className={
          wrapped ? "iris-code-scroll iris-code-wrap" : "iris-code-scroll"
        }
        role="region"
        aria-label={`${language ?? "code"} snippet`}
        tabIndex={0}
      >
        <pre className="iris-code-pre">
          <code>
            {lines.map((line) => (
              <span key={line.lineNumber} className="iris-code-line">
                {line.spans.map((span) => (
                  <span key={span.key} className={span.tokenClass}>
                    {span.content}
                  </span>
                ))}
                {"\n"}
              </span>
            ))}
          </code>
        </pre>
      </div>
    </div>
  );
}
