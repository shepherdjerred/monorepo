import { useQuery } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, WrapTextIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  displayLanguageLabel,
  highlightCode,
  normalizeLanguage,
  plainCodeLines,
} from "./shiki-highlighter.ts";

export type CodeBlockProps = {
  readonly code: string;
  readonly language?: string | undefined;
  readonly filename?: string | undefined;
  readonly showLineNumbers?: boolean | undefined;
  readonly deltaFlash?: boolean | undefined;
  readonly onRendered?: (() => void) | undefined;
};

const COPY_FEEDBACK_MS = 2000;

export function CodeBlock({
  code,
  language,
  filename,
  showLineNumbers = true,
  deltaFlash = false,
  onRendered,
}: CodeBlockProps): React.JSX.Element {
  const [wrapped, setWrapped] = useState(false);
  const [copied, setCopied] = useState<"idle" | "copied" | "failed">("idle");
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(
    undefined,
  );
  const onRenderedRef = useRef(onRendered);
  onRenderedRef.current = onRendered;

  const trimmedEmpty = code.trim() === "";
  const label = displayLanguageLabel(language);
  const canonical = normalizeLanguage(language);

  const highlighted = useQuery({
    queryKey: ["artifacts:shiki", canonical ?? "text", code],
    queryFn: () => highlightCode(code, canonical ?? undefined),
    enabled: !trimmedEmpty && canonical !== null,
    staleTime: Infinity,
  });

  const lines = useMemo(
    () => highlighted.data ?? plainCodeLines(code),
    [highlighted.data, code],
  );

  useEffect(() => {
    if (highlighted.data !== undefined) {
      onRenderedRef.current?.();
    }
  }, [highlighted.data]);

  useEffect(
    () => () => {
      if (copyTimerRef.current !== undefined) {
        globalThis.clearTimeout(copyTimerRef.current);
      }
    },
    [],
  );

  const flashProps = deltaFlash
    ? { "data-delta-flash": "true" as const }
    : undefined;
  const flashClass = deltaFlash ? " ar-md-delta-flash" : "";

  if (trimmedEmpty) {
    return (
      <div
        className={`ar-code ar-code-empty${flashClass}`}
        data-testid="code-block-empty"
        {...flashProps}
      >
        <span>Empty {label === "text" ? "code" : label} block</span>
      </div>
    );
  }

  async function handleCopy(): Promise<void> {
    if (copyTimerRef.current !== undefined) {
      globalThis.clearTimeout(copyTimerRef.current);
    }
    try {
      await navigator.clipboard.writeText(code);
      setCopied("copied");
    } catch {
      setCopied("failed");
    }
    copyTimerRef.current = globalThis.setTimeout(() => {
      setCopied("idle");
    }, COPY_FEEDBACK_MS);
  }

  const copyAnnouncement =
    copied === "copied" ? "Copied" : copied === "failed" ? "Copy failed" : "";

  return (
    <div
      className={`ar-code${wrapped ? " ar-code-wrapped" : ""}${flashClass}`}
      data-testid="code-block"
      data-language={canonical ?? "text"}
      {...flashProps}
    >
      <div className="ar-code-head">
        <span className="ar-code-meta">
          <span className="ar-code-lang">{label}</span>
          {filename === undefined ? null : (
            <span className="ar-code-file">{filename}</span>
          )}
        </span>
        <div className="ar-code-actions">
          <span className="ar-code-status" role="status">
            {copyAnnouncement}
          </span>
          <button
            type="button"
            className="ar-md-tool-btn"
            aria-pressed={wrapped}
            onClick={() => {
              setWrapped((current) => !current);
            }}
          >
            <WrapTextIcon aria-hidden="true" size={13} />
            <span>Wrap</span>
          </button>
          <button
            type="button"
            className="ar-md-tool-btn"
            aria-label={`Copy ${label} code`}
            onClick={() => {
              void handleCopy();
            }}
          >
            {copied === "copied" ? (
              <CheckIcon aria-hidden="true" size={13} />
            ) : (
              <CopyIcon aria-hidden="true" size={13} />
            )}
            <span>{copied === "copied" ? "Copied" : "Copy"}</span>
          </button>
        </div>
      </div>
      <div className="ar-code-body">
        {showLineNumbers ? (
          <div className="ar-code-gutter" aria-hidden="true">
            {lines.map((line) => (
              <span key={line.lineNumber} className="ar-code-lnum">
                {line.lineNumber}
              </span>
            ))}
          </div>
        ) : null}
        <pre tabIndex={0}>
          <code>
            {lines.map((line) => (
              <span key={line.lineNumber} className="ar-code-line">
                {line.spans.length === 0
                  ? "\n"
                  : line.spans.map((span) =>
                      span.tokenClass === undefined ? (
                        span.content
                      ) : (
                        <span key={span.key} className={span.tokenClass}>
                          {span.content}
                        </span>
                      ),
                    )}
                {line.lineNumber < lines.length ? "\n" : null}
              </span>
            ))}
          </code>
        </pre>
      </div>
    </div>
  );
}
