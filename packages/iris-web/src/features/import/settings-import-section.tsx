import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Eye, Loader2, Upload } from "lucide-react";
import { useId, useRef, useState, type DragEvent } from "react";
import {
  formatImportSummaryHeadline,
  IMPORT_FORMAT_OPTIONS,
  ImportFormatSchema,
  isSupportedImportFile,
  uploadChatHistoryImport,
  type ImportFormat,
  type ImportSummary,
} from "#src/features/import/import-client.ts";
import {
  ImportDropzone,
  ImportSummaryBanner,
} from "#src/features/import/import-parts.tsx";
import { announceStatus } from "#src/sync/announcer.ts";
import { useTRPC } from "#src/sync/trpc.ts";

export function SettingsImportSection() {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const dragDepthRef = useRef(0);
  const fileInputId = useId();
  const dropHintId = useId();
  const formatSelectId = useId();
  const archiveCheckboxId = useId();

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [format, setFormat] = useState<ImportFormat>("auto");
  const [archived, setArchived] = useState(true);
  const [dragActive, setDragActive] = useState(false);
  const [summary, setSummary] = useState<ImportSummary | null>(null);
  const [requestError, setRequestError] = useState<string | null>(null);

  const importMutation = useMutation({
    mutationFn: uploadChatHistoryImport,
    onSuccess: async (result) => {
      setSummary(result);
      setRequestError(null);
      announceStatus(formatImportSummaryHeadline(result));
      if (!result.dryRun) {
        await queryClient.invalidateQueries({
          queryKey: trpc.sessions.list.queryKey(),
        });
      }
    },
    onError: (error) => {
      const message =
        error instanceof Error ? error.message : "Chat history import failed.";
      setRequestError(message);
      announceStatus(message, "assertive");
    },
  });

  const busy = importMutation.isPending;
  const pendingMode = busy
    ? importMutation.variables.dryRun
      ? "dry-run"
      : "import"
    : null;

  const selectArchiveFile = (file: File | undefined) => {
    if (file === undefined) return;
    if (!isSupportedImportFile(file)) {
      setRequestError(
        "Unsupported file type. Choose a .zip, .json, or .html export archive.",
      );
      return;
    }
    setSelectedFile(file);
    setSummary(null);
    setRequestError(null);
  };

  const handleClearFile = () => {
    setSelectedFile(null);
    setSummary(null);
    setRequestError(null);
    if (fileInputRef.current !== null) fileInputRef.current.value = "";
  };

  const handleDragEnter = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (busy) return;
    dragDepthRef.current += 1;
    setDragActive(true);
  };

  const handleDragOver = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    if (!busy) event.dataTransfer.dropEffect = "copy";
  };

  const handleDragLeave = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) setDragActive(false);
  };

  const handleDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    dragDepthRef.current = 0;
    setDragActive(false);
    if (!busy) selectArchiveFile(event.dataTransfer.files[0]);
  };

  const triggerImport = (dryRun: boolean) => {
    if (selectedFile === null || busy) return;
    setRequestError(null);
    importMutation.mutate({ file: selectedFile, format, dryRun, archived });
  };

  return (
    <form
      className="iris-ui-stack"
      method="post"
      action="/api/import"
      encType="multipart/form-data"
      aria-label="Import chat history"
      onSubmit={(event) => {
        event.preventDefault();
        triggerImport(false);
      }}
    >
      <ImportDropzone
        fileInputRef={fileInputRef}
        fileInputId={fileInputId}
        dropHintId={dropHintId}
        selectedFile={selectedFile}
        dragActive={dragActive}
        disabled={busy}
        onFileChange={(event) => {
          selectArchiveFile(event.target.files?.[0]);
        }}
        onDragEnter={handleDragEnter}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
        onClearFile={handleClearFile}
      />
      <div className="iris-ui-field">
        <label htmlFor={formatSelectId} className="iris-import-label">
          Export format
        </label>
        <select
          id={formatSelectId}
          name="format"
          className="iris-native-select"
          value={format}
          disabled={busy}
          onChange={(event) => {
            const parsed = ImportFormatSchema.safeParse(event.target.value);
            if (parsed.success) setFormat(parsed.data);
          }}
        >
          {IMPORT_FORMAT_OPTIONS.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      </div>
      <div className="iris-ui-row iris-import-checkbox-row">
        <input
          id={archiveCheckboxId}
          name="archived"
          type="checkbox"
          value="true"
          className="iris-import-checkbox"
          checked={archived}
          disabled={busy}
          onChange={(event) => {
            setArchived(event.target.checked);
          }}
        />
        <label
          htmlFor={archiveCheckboxId}
          className="iris-import-checkbox-label"
        >
          Archive imported chats (recommended)
        </label>
      </div>
      <div className="iris-ui-row iris-import-actions">
        <button
          type="button"
          className="iris-btn"
          disabled={selectedFile === null || busy}
          onClick={() => {
            triggerImport(true);
          }}
        >
          {pendingMode === "dry-run" ? (
            <Loader2 size={14} className="iris-spin" aria-hidden="true" />
          ) : (
            <Eye size={14} aria-hidden="true" />
          )}
          <span>
            {pendingMode === "dry-run" ? "Previewing…" : "Preview (Dry Run)"}
          </span>
        </button>
        <button
          type="submit"
          className="iris-btn iris-btn-primary"
          disabled={selectedFile === null || busy}
        >
          {pendingMode === "import" ? (
            <Loader2 size={14} className="iris-spin" aria-hidden="true" />
          ) : (
            <Upload size={14} aria-hidden="true" />
          )}
          <span>
            {pendingMode === "import" ? "Importing…" : "Import Chats"}
          </span>
        </button>
      </div>
      {requestError === null ? null : (
        <div className="iris-error-banner" role="alert">
          {requestError}
        </div>
      )}
      {summary === null ? null : <ImportSummaryBanner summary={summary} />}
      <p className="iris-import-cli-note">
        Large exports (e.g. 300 MB+ ChatGPT ZIPs) can also be imported directly
        on jobs with: <code>iris-import &lt;archive.zip&gt;</code>
      </p>
    </form>
  );
}
