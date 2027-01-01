import { Loaded, type LoadedErrors } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { UseQueryResult } from "@tanstack/react-query";
import { Check, Copy, Download, RotateCw } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useClipboardCopy } from "#src/features/chat/inspector/copy-utils.ts";
import {
  prettyPrintJsonIfSmall,
  RichFilePreviewPanel,
  RichPreviewModeTabs,
} from "#src/features/workbench/rich-file-preview.tsx";
import {
  classifyScratchPreviewKind,
  formatScratchBytes,
  scratchDownloadUrl,
  scratchHtmlPreviewUrl,
  type ScratchFileDocument,
  type ScratchFileSummary,
  type ScratchTextKind,
} from "#src/features/workbench/scratch-files-helpers.ts";
import { ScratchMediaPreview } from "#src/features/workbench/scratch-media-preview.tsx";

export function ScratchErrorState(p: {
  readonly errors: LoadedErrors;
  readonly onRetry: () => void;
}) {
  return (
    <div className="iris-wb-empty">
      <p className="iris-error-banner" role="alert">
        {Loaded.messageOf(p.errors[0].error)}
      </p>
      <button
        type="button"
        className="iris-btn iris-btn-sm"
        onClick={p.onRetry}
      >
        <RotateCw size={13} aria-hidden="true" /> Retry
      </button>
    </div>
  );
}

function ScratchDocBody(p: {
  readonly sessionId: string;
  readonly doc: ScratchFileDocument;
  readonly kind: ScratchTextKind;
  readonly staleNotice: boolean;
}) {
  const { doc, kind } = p;
  const { state: copyState, copy } = useClipboardCopy(1800);
  const [viewMode, setViewMode] = useState<"rendered" | "raw">("rendered");
  const panelId = useId();
  const displayText = useMemo(
    () =>
      kind === "json"
        ? prettyPrintJsonIfSmall(doc.content, doc.truncated)
        : doc.content,
    [doc.content, doc.truncated, kind],
  );
  const downloadUrl = scratchDownloadUrl(p.sessionId, doc.relativePath);
  const copyLabel =
    copyState === "copied"
      ? "Copied"
      : copyState === "failed"
        ? "Copy failed"
        : "Copy";

  return (
    <div className="iris-scratch-preview">
      {p.staleNotice ? (
        <div className="iris-status-banner">
          Showing cached file content; refresh failed.
        </div>
      ) : null}
      <div className="iris-wb-path-row">
        <code className="iris-inline-code iris-scratch-preview-path">
          {doc.relativePath}
        </code>
        <div className="iris-wb-path-actions">
          <span className="iris-pill">{formatScratchBytes(doc.sizeBytes)}</span>
          <RichPreviewModeTabs
            kind={kind}
            defaultLabel="Preview"
            ariaLabel="Preview mode"
            viewMode={viewMode}
            panelId={panelId}
            onChange={setViewMode}
          />
          <button
            type="button"
            className="iris-btn iris-btn-sm"
            data-copied={copyState === "copied" ? "" : undefined}
            data-failed={copyState === "failed" ? "" : undefined}
            onClick={() => {
              void copy(displayText);
            }}
          >
            {copyState === "copied" ? (
              <Check size={13} aria-hidden="true" />
            ) : (
              <Copy size={13} aria-hidden="true" />
            )}
            {copyLabel}
          </button>
          <a
            href={downloadUrl}
            download={doc.relativePath.split("/").at(-1) ?? "file"}
            className="iris-btn iris-btn-sm"
            aria-label={`Download ${doc.relativePath}`}
          >
            <Download size={13} aria-hidden="true" />
          </a>
        </div>
      </div>
      {doc.truncated ? (
        <div className="iris-status-banner">
          Showing preview — file truncated ({formatScratchBytes(doc.sizeBytes)}{" "}
          total).
        </div>
      ) : null}
      <RichFilePreviewPanel
        kind={kind}
        fileName={doc.relativePath}
        markdownKeyPrefix={`scratch-${p.sessionId}-${doc.relativePath}`}
        htmlPreviewUrl={scratchHtmlPreviewUrl(p.sessionId, doc.relativePath)}
        viewMode={viewMode}
        panelId={panelId}
        displayText={displayText}
      />
    </div>
  );
}

export function ScratchPreviewPane(p: {
  readonly sessionId: string;
  readonly entry: ScratchFileSummary;
  readonly readQuery: UseQueryResult<ScratchFileDocument, unknown>;
}) {
  const kind = classifyScratchPreviewKind(
    p.entry.relativePath,
    p.entry.isBinary,
  );
  switch (kind) {
    case "image":
    case "pdf":
    case "video":
    case "audio":
    case "binary":
      return (
        <ScratchMediaPreview
          sessionId={p.sessionId}
          entry={p.entry}
          kind={kind}
        />
      );
    case "html":
    case "markdown":
    case "mermaid":
    case "geojson":
    case "csv":
    case "json":
    case "text":
      return (
        <LoadingBlock
          values={{ doc: Loaded.fromQuery(p.readQuery) }}
          fallback={
            <div className="iris-wb-empty">
              <p className="iris-message-meta">
                Loading {p.entry.relativePath}…
              </p>
            </div>
          }
          renderError={(errors) => (
            <ScratchErrorState
              errors={errors}
              onRetry={() => {
                void p.readQuery.refetch();
              }}
            />
          )}
        >
          {({ doc }, meta) =>
            doc.isBinary ? (
              <ScratchMediaPreview
                sessionId={p.sessionId}
                entry={{ ...p.entry, isBinary: true }}
                kind="binary"
              />
            ) : (
              <ScratchDocBody
                key={doc.relativePath}
                sessionId={p.sessionId}
                doc={doc}
                kind={kind}
                staleNotice={meta.errors.length > 0}
              />
            )
          }
        </LoadingBlock>
      );
  }
}
