import {
  AlertCircle,
  CheckCircle2,
  Eye,
  FileArchive,
  Upload,
  X,
} from "lucide-react";
import type { ChangeEvent, DragEvent, RefObject } from "react";
import { formatExternalSourceLabel } from "#src/features/import/import-badge.tsx";
import {
  formatFileSize,
  formatImportSummaryHeadline,
  IMPORT_ARCHIVE_OPTIONS,
  IMPORT_FORMAT_OPTIONS,
  ImportArchiveOptionSchema,
  ImportFormatSchema,
  pluralize,
  type ImportArchiveOption,
  type ImportFormat,
  type ImportSummary,
} from "#src/features/import/import-client.ts";

export function ImportOptionsFields(props: {
  readonly formatSelectId: string;
  readonly archiveSelectId: string;
  readonly format: ImportFormat;
  readonly archived: ImportArchiveOption;
  readonly disabled: boolean;
  readonly onFormatChange: (format: ImportFormat) => void;
  readonly onArchivedChange: (archived: ImportArchiveOption) => void;
}) {
  return (
    <>
      <div className="iris-ui-field">
        <label htmlFor={props.formatSelectId} className="iris-import-label">
          Export format
        </label>
        <select
          id={props.formatSelectId}
          name="format"
          className="iris-native-select"
          value={props.format}
          disabled={props.disabled}
          onChange={(event) => {
            const parsed = ImportFormatSchema.safeParse(event.target.value);
            if (parsed.success) props.onFormatChange(parsed.data);
          }}
        >
          {IMPORT_FORMAT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <div className="iris-ui-field">
        <label htmlFor={props.archiveSelectId} className="iris-import-label">
          Archive state
        </label>
        <select
          id={props.archiveSelectId}
          name="archived"
          className="iris-native-select"
          value={props.archived}
          disabled={props.disabled}
          onChange={(event) => {
            const parsed = ImportArchiveOptionSchema.safeParse(
              event.target.value,
            );
            if (parsed.success) props.onArchivedChange(parsed.data);
          }}
        >
          {IMPORT_ARCHIVE_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
    </>
  );
}

export function ImportSummaryBanner({
  summary,
}: {
  readonly summary: ImportSummary;
}) {
  const headline = formatImportSummaryHeadline(summary);
  const detectedLabel =
    summary.format === "auto"
      ? null
      : formatExternalSourceLabel(summary.format);
  const Icon = summary.dryRun ? Eye : CheckCircle2;

  return (
    <div className="iris-ui-stack">
      <div
        className="iris-ui-stack iris-import-summary"
        role="status"
        data-dry-run={summary.dryRun ? "true" : "false"}
      >
        <div className="iris-ui-row iris-import-summary-head">
          <Icon
            size={15}
            aria-hidden="true"
            className="iris-import-summary-icon"
          />
          <span>{headline}</span>
        </div>
        <div className="iris-ui-row iris-import-metrics">
          {detectedLabel === null ? null : (
            <span className="iris-pill iris-import-metric-chip">
              Source: {detectedLabel}
            </span>
          )}
          <span className="iris-pill iris-import-metric-chip">
            Parsed: {String(summary.totalParsed)}
          </span>
          <span className="iris-pill iris-import-metric-chip">
            {summary.dryRun ? "Ready" : "Imported"}:{" "}
            {String(summary.importedCount)}
          </span>
          <span className="iris-pill iris-import-metric-chip">
            Messages: {String(summary.totalMessages)}
          </span>
          <span className="iris-pill iris-import-metric-chip">
            Duplicates: {String(summary.skippedDuplicates)}
          </span>
          {summary.emptySkipped > 0 ? (
            <span className="iris-pill iris-import-metric-chip">
              Empty skipped: {String(summary.emptySkipped)}
            </span>
          ) : null}
        </div>
      </div>
      {summary.errors.length > 0 ? (
        <div
          className="iris-ui-stack iris-error-banner iris-import-errors"
          role="alert"
        >
          <div className="iris-ui-row iris-import-errors-head">
            <AlertCircle size={14} aria-hidden="true" />
            <span>
              {pluralize(
                summary.errors.length,
                "import error",
                "import errors",
              )}
            </span>
          </div>
          <ul className="iris-import-error-list">
            {summary.errors.map((err, index) => (
              <li key={`${String(index)}-${err}`}>{err}</li>
            ))}
          </ul>
        </div>
      ) : null}
    </div>
  );
}

export type ImportDropzoneProps = {
  readonly fileInputRef: RefObject<HTMLInputElement | null>;
  readonly fileInputId: string;
  readonly dropHintId: string;
  readonly selectedFile: File | null;
  readonly dragActive: boolean;
  readonly disabled: boolean;
  readonly onFileChange: (event: ChangeEvent<HTMLInputElement>) => void;
  readonly onDragEnter: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDragLeave: (event: DragEvent<HTMLDivElement>) => void;
  readonly onDrop: (event: DragEvent<HTMLDivElement>) => void;
  readonly onClearFile: () => void;
};

export function ImportDropzone(props: ImportDropzoneProps) {
  return (
    <div className="iris-ui-stack">
      <div
        className="iris-import-dropzone"
        data-drag-active={props.dragActive ? "true" : "false"}
        data-has-file={props.selectedFile === null ? "false" : "true"}
        onDragEnter={props.onDragEnter}
        onDragOver={props.onDragOver}
        onDragLeave={props.onDragLeave}
        onDrop={props.onDrop}
      >
        <input
          ref={props.fileInputRef}
          id={props.fileInputId}
          name="file"
          type="file"
          accept=".zip,.json,.html"
          className="iris-import-file-input"
          aria-describedby={props.dropHintId}
          disabled={props.disabled}
          onChange={props.onFileChange}
        />
        <label
          htmlFor={props.fileInputId}
          className="iris-import-dropzone-label"
        >
          <Upload
            size={18}
            aria-hidden="true"
            className="iris-import-drop-icon"
          />
          <span className="iris-import-drop-title">
            Drop an export archive here, or{" "}
            <span className="iris-import-browse-link">choose a file</span>
          </span>
        </label>
        <p id={props.dropHintId} className="iris-import-drop-hint">
          ChatGPT, Claude Web, or Google Gemini export (.zip, .json, .html)
        </p>
      </div>
      {props.selectedFile === null ? null : (
        <div className="iris-ui-row iris-import-file-pill">
          <FileArchive
            size={15}
            aria-hidden="true"
            className="iris-import-drop-icon"
          />
          <span className="iris-import-file-meta">
            <span className="iris-import-file-name">
              {props.selectedFile.name}
            </span>
            <span className="iris-import-file-size" aria-hidden="true">
              ·
            </span>
            <span className="iris-import-file-size">
              {formatFileSize(props.selectedFile.size)}
            </span>
          </span>
          <button
            type="button"
            className="iris-btn iris-btn-ghost iris-btn-sm"
            aria-label="Clear selected file"
            disabled={props.disabled}
            onClick={props.onClearFile}
          >
            <X size={13} aria-hidden="true" />
            <span>Clear</span>
          </button>
        </div>
      )}
    </div>
  );
}
