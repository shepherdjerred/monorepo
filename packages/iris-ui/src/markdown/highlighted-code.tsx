import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";
import { classifyDiffLine } from "#src/markdown/code-block-chrome.tsx";
import {
  highlightCodeLines,
  plainCodeLines,
  type CodeLine,
} from "#src/markdown/shiki-highlight.ts";

const EXT_TO_LANG: Readonly<Record<string, string>> = {
  ".ts": "ts",
  ".mts": "ts",
  ".cts": "ts",
  ".tsx": "tsx",
  ".js": "js",
  ".mjs": "js",
  ".cjs": "js",
  ".jsx": "jsx",
  ".json": "json",
  ".sh": "bash",
  ".bash": "bash",
  ".zsh": "bash",
  ".py": "python",
  ".sql": "sql",
  ".yaml": "yaml",
  ".yml": "yaml",
  ".css": "css",
  ".html": "html",
  ".htm": "html",
  ".rs": "rust",
  ".swift": "swift",
  ".md": "markdown",
  ".markdown": "markdown",
  ".mmd": "mermaid",
  ".mermaid": "mermaid",
  ".geojson": "json",
  ".diff": "diff",
  ".patch": "diff",
};

export function inferCodeLanguageFromPath(
  filePath: string,
): string | undefined {
  const lower = filePath.trim().toLowerCase();
  const dot = lower.lastIndexOf(".");
  if (dot <= 0) return undefined;
  return EXT_TO_LANG[lower.slice(dot)];
}

export function HighlightedCode({
  code,
  language,
  className = "iris-tool-pre",
  showLineNumbers = false,
}: {
  readonly code: string;
  readonly language?: string | undefined;
  readonly className?: string;
  readonly showLineNumbers?: boolean;
}) {
  const normalizedLang = (language ?? "").trim().toLowerCase();
  const fallbackLines = useMemo(() => plainCodeLines(code), [code]);
  const highlightQuery = useQuery({
    queryKey: ["iris-shiki", normalizedLang, code],
    queryFn: () => highlightCodeLines(code, normalizedLang),
    enabled: normalizedLang !== "" && code.length > 0 && code.length <= 80_000,
    staleTime: Number.POSITIVE_INFINITY,
    networkMode: "always",
  });

  const lines: readonly CodeLine[] = highlightQuery.data ?? fallbackLines;
  const isDiff = normalizedLang === "diff" || normalizedLang === "patch";

  return (
    <pre className={className} tabIndex={0}>
      <code>
        {lines.map((line, idx) => (
          <span
            key={line.lineNumber}
            className={
              showLineNumbers
                ? "iris-hl-line"
                : isDiff
                  ? "iris-code-line"
                  : undefined
            }
            data-diff={classifyDiffLine(isDiff, line)}
          >
            {showLineNumbers ? (
              <span className="iris-hl-ln" aria-hidden="true">
                {line.lineNumber}
              </span>
            ) : null}
            {line.spans.map((span) => (
              <span key={span.key} className={span.tokenClass}>
                {span.content}
              </span>
            ))}
            {idx < lines.length - 1 ? "\n" : null}
          </span>
        ))}
      </code>
    </pre>
  );
}
