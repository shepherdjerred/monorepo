import type { FilePart } from "@shepherdjerred/iris-protocol/messages";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Check, Copy, Download, ExternalLink } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { useClipboardCopy } from "#src/features/chat/inspector/copy-utils.ts";
import {
  prettyPrintJsonIfSmall,
  RichFilePreviewPanel,
  RichPreviewModeTabs,
} from "#src/features/workbench/rich-file-preview.tsx";
import { ScratchErrorState } from "#src/features/workbench/scratch-file-preview.tsx";
import { formatScratchBytes } from "#src/features/workbench/scratch-files-helpers.ts";
import { attachmentDownloadUrl, attachmentUrl } from "#src/sync/uploads.ts";

export type InlineDocumentKind =
  | "pdf"
  | "markdown"
  | "mermaid"
  | "geojson"
  | "csv"
  | "json"
  | "text";

const MAX_PREVIEW_BYTES = 256 * 1024;
const MAX_DISPLAY_CHARS = 256_000;

const MARKDOWN_MEDIA_TYPES = new Set(["text/markdown", "text/x-markdown"]);
const MARKDOWN_EXTENSIONS = new Set([".md", ".markdown"]);
const MERMAID_EXTENSIONS = new Set([".mmd", ".mermaid"]);
const GEOJSON_EXTENSIONS = new Set([".geojson"]);
const CSV_MEDIA_TYPES = new Set(["text/csv", "text/tab-separated-values"]);
const CSV_EXTENSIONS = new Set([".csv", ".tsv"]);
const TEXT_MEDIA_TYPES = new Set(["text/plain"]);
const TEXT_EXTENSIONS = new Set([
  ".txt",
  ".yaml",
  ".yml",
  ".toml",
  ".xml",
  ".sql",
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".py",
  ".sh",
  ".css",
  ".diff",
  ".patch",
]);

function normalizeMediaType(mediaType: string): string {
  return mediaType.split(";")[0]?.trim().toLowerCase() ?? "";
}

function extractExtension(name: string): string {
  const lower = name.trim().toLowerCase();
  const dot = lower.lastIndexOf(".");
  return dot > 0 && dot < lower.length - 1 ? lower.slice(dot) : "";
}

export function classifyInlineDocument(
  mediaType: string,
  name: string,
): InlineDocumentKind | null {
  const base = normalizeMediaType(mediaType);
  const ext = extractExtension(name);
  if (base === "application/pdf" || ext === ".pdf") return "pdf";
  if (MARKDOWN_MEDIA_TYPES.has(base) || MARKDOWN_EXTENSIONS.has(ext)) {
    return "markdown";
  }
  if (MERMAID_EXTENSIONS.has(ext)) return "mermaid";
  if (base === "application/geo+json" || GEOJSON_EXTENSIONS.has(ext)) {
    return "geojson";
  }
  if (CSV_MEDIA_TYPES.has(base) || CSV_EXTENSIONS.has(ext)) return "csv";
  if (base === "application/json" || ext === ".json") return "json";
  if (TEXT_MEDIA_TYPES.has(base) || TEXT_EXTENSIONS.has(ext)) return "text";
  return null;
}

export function isInlineDocumentAttachment(
  mediaType: string,
  name: string,
): boolean {
  return classifyInlineDocument(mediaType, name) !== null;
}

export function formatDocumentText(
  raw: string,
  docKind: Exclude<InlineDocumentKind, "pdf">,
  truncated: boolean,
): string {
  if (docKind !== "json") return raw;
  return prettyPrintJsonIfSmall(raw, truncated);
}

type FetchedDocumentText = {
  readonly content: string;
  readonly truncated: boolean;
};

async function fetchDocumentText(
  url: string,
  sizeBytes: number,
  signal: AbortSignal,
): Promise<FetchedDocumentText> {
  const cappedRequest = sizeBytes > MAX_PREVIEW_BYTES;
  const headers: HeadersInit = cappedRequest
    ? { Range: `bytes=0-${String(MAX_PREVIEW_BYTES - 1)}` }
    : {};
  const res = await fetch(url, { signal, headers });
  if (!res.ok) {
    throw new Error(`Could not load document (${String(res.status)})`);
  }
  const raw = await res.text();
  if (raw.length > MAX_DISPLAY_CHARS) {
    return { content: raw.slice(0, MAX_DISPLAY_CHARS), truncated: true };
  }
  return { content: raw, truncated: cappedRequest || res.status === 206 };
}

function DocumentPdfView({
  part,
  title,
  inlineUrl,
  downloadUrl,
}: {
  readonly part: FilePart;
  readonly title: string;
  readonly inlineUrl: string;
  readonly downloadUrl: string;
}) {
  return (
    <div className="iris-wb-inspector">
      <div className="iris-wb-path-row">
        <code className="iris-inline-code iris-scratch-preview-path">
          {part.name}
        </code>
        <div className="iris-wb-path-actions">
          <span className="iris-pill">
            {formatScratchBytes(part.sizeBytes)}
          </span>
          <a
            href={inlineUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="iris-btn iris-btn-sm"
            aria-label={`Open ${part.name} in new tab`}
          >
            <ExternalLink size={13} aria-hidden="true" /> Open in tab
          </a>
          <a
            href={downloadUrl}
            download={part.name}
            className="iris-btn iris-btn-sm"
            aria-label={`Download ${part.name}`}
          >
            <Download size={13} aria-hidden="true" /> Download
          </a>
        </div>
      </div>
      <div className="iris-wb-frame-wrap" style={{ minHeight: "280px" }}>
        <object
          data={inlineUrl}
          type="application/pdf"
          aria-label={title}
          className="iris-wb-iframe"
        >
          <div className="iris-wb-empty">
            <p className="iris-message-meta">
              Inline PDF preview isn&apos;t available in this browser.
            </p>
            <a
              href={inlineUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="iris-btn iris-btn-sm"
            >
              <ExternalLink size={13} aria-hidden="true" /> Open {part.name}
            </a>
          </div>
        </object>
      </div>
    </div>
  );
}

export function DocumentTextBody({
  sessionId,
  part,
  docKind,
  content,
  truncated,
  staleNotice,
  downloadUrl,
}: {
  readonly sessionId: string;
  readonly part: FilePart;
  readonly docKind: Exclude<InlineDocumentKind, "pdf">;
  readonly content: string;
  readonly truncated: boolean;
  readonly staleNotice: boolean;
  readonly downloadUrl: string;
}) {
  const [viewMode, setViewMode] = useState<"rendered" | "raw">("rendered");
  const { copied, copy } = useClipboardCopy(1500);
  const panelId = useId();
  const displayText = useMemo(
    () => formatDocumentText(content, docKind, truncated),
    [content, docKind, truncated],
  );

  return (
    <div className="iris-scratch-preview">
      {staleNotice ? (
        <div className="iris-status-banner">
          Showing cached document; refresh failed.
        </div>
      ) : null}
      <div className="iris-wb-path-row">
        <code className="iris-inline-code iris-scratch-preview-path">
          {part.name}
        </code>
        <div className="iris-wb-path-actions">
          <span className="iris-pill">
            {formatScratchBytes(part.sizeBytes)}
          </span>
          <RichPreviewModeTabs
            kind={docKind}
            defaultLabel="Rendered"
            ariaLabel="Document view mode"
            viewMode={viewMode}
            panelId={panelId}
            onChange={setViewMode}
          />
          <button
            type="button"
            className="iris-btn iris-btn-sm"
            onClick={() => {
              void copy(displayText);
            }}
          >
            {copied ? (
              <Check size={13} aria-hidden="true" />
            ) : (
              <Copy size={13} aria-hidden="true" />
            )}
            {copied ? "Copied" : "Copy"}
          </button>
          <a
            href={downloadUrl}
            download={part.name}
            className="iris-btn iris-btn-sm"
            aria-label={`Download ${part.name}`}
          >
            <Download size={13} aria-hidden="true" /> Download
          </a>
        </div>
      </div>
      {truncated ? (
        <div className="iris-status-banner">
          Showing first {formatScratchBytes(MAX_PREVIEW_BYTES)} of{" "}
          {formatScratchBytes(part.sizeBytes)} — download for the complete file.
        </div>
      ) : null}
      <RichFilePreviewPanel
        kind={docKind}
        fileName={part.name}
        markdownKeyPrefix={`doc-${sessionId}-${part.blobRef}`}
        viewMode={viewMode}
        panelId={panelId}
        displayText={displayText}
      />
    </div>
  );
}

function DocumentTextView({
  sessionId,
  part,
  docKind,
  inlineUrl,
  downloadUrl,
}: {
  readonly sessionId: string;
  readonly part: FilePart;
  readonly docKind: Exclude<InlineDocumentKind, "pdf">;
  readonly inlineUrl: string;
  readonly downloadUrl: string;
}) {
  const docQuery = useQuery({
    queryKey: [
      "iris-document-preview",
      sessionId,
      part.blobRef,
      part.sizeBytes,
    ],
    queryFn: ({ signal }) =>
      fetchDocumentText(inlineUrl, part.sizeBytes, signal),
    staleTime: 60_000,
  });

  return (
    <LoadingBlock
      values={{ doc: Loaded.fromQuery(docQuery) }}
      fallback={
        <div className="iris-wb-empty">
          <p className="iris-message-meta">Loading {part.name}…</p>
        </div>
      }
      renderError={(errors) => (
        <ScratchErrorState
          errors={errors}
          onRetry={() => {
            void docQuery.refetch();
          }}
        />
      )}
    >
      {({ doc }, meta) => (
        <DocumentTextBody
          sessionId={sessionId}
          part={part}
          docKind={docKind}
          content={doc.content}
          truncated={doc.truncated}
          staleNotice={meta.errors.length > 0}
          downloadUrl={downloadUrl}
        />
      )}
    </LoadingBlock>
  );
}

export function WorkbenchDocumentView({
  sessionId,
  part,
  title,
}: {
  readonly sessionId: string;
  readonly part: FilePart;
  readonly title: string;
}) {
  const inlineUrl = attachmentUrl(sessionId, part.blobRef, part.name);
  const downloadUrl = attachmentDownloadUrl(sessionId, part.blobRef, part.name);
  const docKind = classifyInlineDocument(part.mediaType, part.name) ?? "text";

  if (docKind === "pdf") {
    return (
      <DocumentPdfView
        part={part}
        title={title}
        inlineUrl={inlineUrl}
        downloadUrl={downloadUrl}
      />
    );
  }
  return (
    <DocumentTextView
      sessionId={sessionId}
      part={part}
      docKind={docKind}
      inlineUrl={inlineUrl}
      downloadUrl={downloadUrl}
    />
  );
}
