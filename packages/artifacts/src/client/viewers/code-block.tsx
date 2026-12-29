import { skipToken, useQuery } from "@tanstack/react-query";
import { CheckIcon, CopyIcon, WrapTextIcon } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  displayLanguageLabel,
  normalizeLanguage,
  plainCodeLines,
  type HighlightedLine,
} from "./code/shiki-highlighter.ts";
import { highlightCodeInWorker } from "./code/shiki-worker-client.ts";

export type CodeBlockProps = {
  readonly code: string;
  readonly language?: string | undefined;
  readonly filename?: string | undefined;
  readonly showLineNumbers?: boolean | undefined;
  readonly deltaFlash?: boolean | undefined;
  readonly onRendered?: (() => void) | undefined;
};

type CopyState = "idle" | "copied" | "failed";

const COPY_FEEDBACK_MS = 2000;

function announcementFor(copied: CopyState): string {
  if (copied === "copied") return "Copied";
  if (copied === "failed") return "Copy failed";
  return "";
}

function CodeBlockHeader({
  label,
  filename,
  wrapped,
  copied,
  onToggleWrap,
  onCopy,
}: {
  readonly label: string;
  readonly filename: string | undefined;
  readonly wrapped: boolean;
  readonly copied: CopyState;
  readonly onToggleWrap: () => void;
  readonly onCopy: () => void;
}): React.JSX.Element {
  return (
    <div className="ar-code-head">
      <span className="ar-code-meta">
        <span className="ar-code-lang">{label}</span>
        {filename === undefined ? null : (
          <span className="ar-code-file">{filename}</span>
        )}
      </span>
      <div className="ar-code-actions">
        <span className="ar-code-status" role="status">
          {announcementFor(copied)}
        </span>
        <button
          type="button"
          className="ar-md-tool-btn"
          aria-pressed={wrapped}
          onClick={onToggleWrap}
        >
          <WrapTextIcon aria-hidden="true" size={13} />
          <span>Wrap</span>
        </button>
        <button
          type="button"
          className="ar-md-tool-btn"
          aria-label={`Copy ${label} code`}
          onClick={onCopy}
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
  );
}

function CodeBlockLines({
  lines,
  showLineNumbers,
}: {
  readonly lines: readonly HighlightedLine[];
  readonly showLineNumbers: boolean;
}): React.JSX.Element {
  return (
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
              {line.spans.map((span) =>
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
  );
}

export function CodeBlock({
  code,
  language,
  filename,
  showLineNumbers = true,
  deltaFlash = false,
  onRendered,
}: CodeBlockProps): React.JSX.Element {
  const [wrapped, setWrapped] = useState(false);
  const [copied, setCopied] = useState<CopyState>("idle");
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
    queryFn:
      canonical === null
        ? skipToken
        : ({ signal }) => highlightCodeInWorker(code, canonical, signal),
    enabled: !trimmedEmpty,
    staleTime: Infinity,
  });

  const lines = useMemo(
    () => highlighted.data ?? plainCodeLines(code),
    [highlighted.data, code],
  );

  useEffect(() => {
    if (highlighted.data !== undefined) onRenderedRef.current?.();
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

  return (
    <div
      className={`ar-code${wrapped ? " ar-code-wrapped" : ""}${flashClass}`}
      data-testid="code-block"
      data-language={canonical ?? "text"}
      {...flashProps}
    >
      <CodeBlockHeader
        label={label}
        filename={filename}
        wrapped={wrapped}
        copied={copied}
        onToggleWrap={() => {
          setWrapped((current) => !current);
        }}
        onCopy={() => {
          void handleCopy();
        }}
      />
      <CodeBlockLines lines={lines} showLineNumbers={showLineNumbers} />
    </div>
  );
}
