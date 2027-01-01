import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, Search, WrapText } from "lucide-react";
import { useMemo, useState } from "react";
import { useTRPC } from "#src/sync/trpc.ts";

export function useCopyText() {
  const [copied, setCopied] = useState(false);
  const copy = async (text: string) => {
    if (text === "") return;
    await navigator.clipboard.writeText(text);
    setCopied(true);
    setTimeout(() => {
      setCopied(false);
    }, 1500);
  };
  return { copied, copy };
}

type NumberedLine = {
  readonly lineNumber: number;
  readonly text: string;
};

function filterLogLines(
  content: string,
  query: string,
): { readonly total: number; readonly lines: readonly NumberedLine[] } {
  const rawLines = content.split("\n");
  const needle = query.trim().toLowerCase();
  if (needle === "") {
    return {
      total: rawLines.length,
      lines: rawLines.map((text, idx) => ({ lineNumber: idx + 1, text })),
    };
  }
  const matched: NumberedLine[] = [];
  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i] ?? "";
    if (line.toLowerCase().includes(needle)) {
      matched.push({ lineNumber: i + 1, text: line });
    }
  }
  return { total: rawLines.length, lines: matched };
}

function ToolLogBody({
  content,
  truncatedBytes,
  staleNotice,
}: {
  readonly content: string;
  readonly truncatedBytes?: number | undefined;
  readonly staleNotice: boolean;
}) {
  const [filter, setFilter] = useState("");
  const [wrapped, setWrapped] = useState(false);
  const { copied, copy } = useCopyText();

  const filtered = useMemo(
    () => filterLogLines(content, filter),
    [content, filter],
  );
  const hasFilter = filter.trim() !== "";
  const countLabel = hasFilter
    ? `${String(filtered.lines.length)} / ${String(filtered.total)} lines`
    : `${String(filtered.total)} lines`;

  return (
    <div className="iris-wb-inspector">
      {staleNotice ? (
        <div className="iris-status-banner">
          Showing cached log; refresh failed.
        </div>
      ) : null}

      <div className="iris-wb-filter-bar">
        <div className="iris-wb-search-wrap">
          <Search
            size={13}
            aria-hidden="true"
            className="iris-wb-search-icon"
          />
          <input
            type="search"
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
            }}
            placeholder="Filter log lines…"
            aria-label="Filter log lines"
            className="iris-wb-search-input"
          />
        </div>
        <span className="iris-pill iris-wb-count-pill">{countLabel}</span>
        <button
          type="button"
          className={
            wrapped
              ? "iris-ui-util-btn iris-ui-util-active"
              : "iris-ui-util-btn"
          }
          aria-label={wrapped ? "Disable line wrap" : "Enable line wrap"}
          aria-pressed={wrapped}
          data-iris-tooltip={wrapped ? "Disable line wrap" : "Enable line wrap"}
          onClick={() => {
            setWrapped((prev) => !prev);
          }}
        >
          <WrapText size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="iris-btn iris-btn-sm"
          onClick={() => {
            void copy(content);
          }}
        >
          {copied ? (
            <Check size={13} aria-hidden="true" />
          ) : (
            <Copy size={13} aria-hidden="true" />
          )}
          {copied ? "Copied" : "Copy Full Log"}
        </button>
      </div>

      {truncatedBytes !== undefined && truncatedBytes > 0 ? (
        <div className="iris-message-meta">
          Full output restored ({String(truncatedBytes)} truncated inline bytes
          included).
        </div>
      ) : null}

      <div
        className={
          wrapped ? "iris-wb-log-scroll iris-wb-wrap" : "iris-wb-log-scroll"
        }
        role="region"
        aria-label="Full command output"
        tabIndex={0}
      >
        {filtered.lines.length === 0 ? (
          <div className="iris-wb-empty">
            <p className="iris-message-meta">
              No lines match “{filter.trim()}”.
            </p>
          </div>
        ) : (
          <div className="iris-wb-code-lines">
            {filtered.lines.map((row) => (
              <div key={row.lineNumber} className="iris-wb-code-row">
                <span className="iris-wb-code-ln" aria-hidden="true">
                  {row.lineNumber}
                </span>
                <span className="iris-wb-code-text">
                  {row.text === "" ? "\u{00A0}" : row.text}
                </span>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

export function WorkbenchToolLogView({
  sessionId,
  blobRef,
  truncatedBytes,
}: {
  readonly sessionId: string;
  readonly blobRef: string;
  readonly truncatedBytes?: number | undefined;
}) {
  const trpc = useTRPC();
  const blobQuery = useQuery(
    trpc.sessions.outputBlob.queryOptions({ sessionId, blobRef }),
  );

  return (
    <LoadingBlock
      values={{ blob: Loaded.fromQuery(blobQuery) }}
      fallback={
        <div className="iris-wb-empty">
          <p className="iris-message-meta">Loading full command output…</p>
        </div>
      }
      renderError={() => (
        <div className="iris-wb-empty">
          <p className="iris-error-banner" role="alert">
            {blobQuery.error === null
              ? "Could not load command output."
              : blobQuery.error.message}
          </p>
        </div>
      )}
    >
      {({ blob }, meta) => (
        <ToolLogBody
          content={blob.content}
          truncatedBytes={truncatedBytes}
          staleNotice={meta.errors.length > 0}
        />
      )}
    </LoadingBlock>
  );
}

export function WorkbenchObsidianDiffView({
  vaultLabel,
  relativePath,
  mode,
  existed,
  previousBytes,
  newBytes,
  reason,
  contentPreview,
  truncated,
}: {
  readonly vaultLabel: string;
  readonly relativePath: string;
  readonly mode: string;
  readonly existed: boolean;
  readonly previousBytes: number;
  readonly newBytes: number;
  readonly reason: string;
  readonly contentPreview: string;
  readonly truncated: boolean;
}) {
  const [wrapped, setWrapped] = useState(true);
  const { copied, copy } = useCopyText();

  const lines = useMemo<readonly NumberedLine[]>(
    () =>
      contentPreview
        .split("\n")
        .map((text, idx) => ({ lineNumber: idx + 1, text })),
    [contentPreview],
  );
  const modeLabel =
    mode === "append" ? "Append" : existed ? "Overwrite" : "New note";
  const sizeLabel = existed
    ? `${String(previousBytes)} B → ${mode === "append" ? `+${String(newBytes)} B` : `${String(newBytes)} B`}`
    : `${String(newBytes)} B`;
  const isAdditive = mode === "append" || !existed;

  return (
    <div className="iris-wb-inspector">
      <div className="iris-wb-meta-row">
        <span className="iris-pill">{vaultLabel}</span>
        <span className="iris-pill iris-pill-accent">{modeLabel}</span>
        <span className="iris-pill">{sizeLabel}</span>
        <span className="iris-pill">{String(lines.length)} lines</span>
      </div>

      <div className="iris-wb-path-row">
        {relativePath === "" ? (
          <span className="iris-message-meta">Vault note preview</span>
        ) : (
          <code className="iris-inline-code iris-wb-path-code">
            {relativePath}
          </code>
        )}
        <div className="iris-wb-path-actions">
          <button
            type="button"
            className={
              wrapped
                ? "iris-ui-util-btn iris-ui-util-active"
                : "iris-ui-util-btn"
            }
            aria-label={wrapped ? "Disable line wrap" : "Enable line wrap"}
            aria-pressed={wrapped}
            data-iris-tooltip={
              wrapped ? "Disable line wrap" : "Enable line wrap"
            }
            onClick={() => {
              setWrapped((prev) => !prev);
            }}
          >
            <WrapText size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className="iris-btn iris-btn-sm"
            onClick={() => {
              void copy(contentPreview);
            }}
          >
            {copied ? (
              <Check size={13} aria-hidden="true" />
            ) : (
              <Copy size={13} aria-hidden="true" />
            )}
            {copied ? "Copied" : "Copy content"}
          </button>
        </div>
      </div>

      {reason === "" ? null : (
        <div className="iris-status-banner">
          <span>
            <strong>Reason:</strong> {reason}
          </span>
        </div>
      )}

      <div
        className={
          wrapped ? "iris-wb-log-scroll iris-wb-wrap" : "iris-wb-log-scroll"
        }
        role="region"
        aria-label="Obsidian note content preview"
        tabIndex={0}
      >
        <div className="iris-wb-code-lines">
          {lines.map((row) => (
            <div
              key={row.lineNumber}
              className={
                isAdditive
                  ? "iris-wb-code-row iris-wb-diff-added"
                  : "iris-wb-code-row"
              }
            >
              <span className="iris-wb-code-ln" aria-hidden="true">
                {row.lineNumber}
              </span>
              {isAdditive ? (
                <span className="iris-wb-diff-sign" aria-hidden="true">
                  +
                </span>
              ) : null}
              <span className="iris-wb-code-text">
                {row.text === "" ? "\u{00A0}" : row.text}
              </span>
            </div>
          ))}
        </div>
      </div>

      {truncated ? (
        <p className="iris-message-meta" style={{ margin: 0 }}>
          Preview truncated — approve or inspect the note after writing for full
          length.
        </p>
      ) : null}
    </div>
  );
}
