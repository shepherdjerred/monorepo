import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { File, FileCode2, FileText, FolderOpen, RotateCw } from "lucide-react";
import { useState } from "react";
import {
  ScratchErrorState,
  ScratchPreviewPane,
} from "#src/features/workbench/scratch-file-preview.tsx";
import {
  formatScratchBytes,
  isMarkdownScratchFile,
  pickDefaultScratchPath,
  splitFileExtension,
  type ScratchFileSummary,
} from "#src/features/workbench/scratch-files-helpers.ts";
import { useTRPC } from "#src/sync/trpc.ts";

function ScratchFilePicker(p: {
  readonly files: readonly ScratchFileSummary[];
  readonly selectedPath: string | null;
  readonly isFetching: boolean;
  readonly onSelect: (relativePath: string) => void;
  readonly onRefresh: () => void;
}) {
  const count = p.files.length;
  return (
    <div className="iris-scratch-sidebar">
      <div className="iris-scratch-head">
        <span className="iris-message-meta">
          {count === 1 ? "1 file" : `${String(count)} files`}
        </span>
        <button
          type="button"
          className="iris-ui-util-btn"
          aria-label="Refresh workspace files"
          title="Refresh workspace files"
          onClick={p.onRefresh}
        >
          <RotateCw
            size={13}
            aria-hidden="true"
            className={p.isFetching ? "iris-spin" : undefined}
          />
        </button>
      </div>
      <ul className="iris-scratch-list" aria-label="Workspace files">
        {p.files.map((file) => {
          const [stem, ext] = splitFileExtension(file.relativePath);
          const Icon = file.isBinary
            ? File
            : isMarkdownScratchFile(file.relativePath)
              ? FileText
              : FileCode2;
          const active = file.relativePath === p.selectedPath;
          return (
            <li key={file.relativePath}>
              <button
                type="button"
                className="iris-scratch-item"
                aria-current={active ? "true" : undefined}
                onClick={() => {
                  p.onSelect(file.relativePath);
                }}
              >
                <span className="iris-scratch-item-main">
                  <Icon
                    size={13}
                    aria-hidden="true"
                    className="iris-scratch-icon"
                  />
                  <span className="iris-scratch-path" title={file.relativePath}>
                    <span className="iris-scratch-path-stem">{stem}</span>
                    {ext}
                  </span>
                </span>
                <span className="iris-scratch-size">
                  {formatScratchBytes(file.sizeBytes)}
                </span>
              </button>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

export function ScratchFilesView({
  sessionId,
  initialPath,
}: {
  readonly sessionId: string;
  readonly initialPath?: string | undefined;
}) {
  const trpc = useTRPC();
  const [picked, setPicked] = useState<
    readonly [string, string | undefined, string] | null
  >(null);

  const listQuery = useQuery(
    trpc.sessions.listScratchFiles.queryOptions({ sessionId }),
  );
  const files: readonly ScratchFileSummary[] = listQuery.data?.files ?? [];
  const manualPath =
    picked?.[0] === sessionId && picked[1] === initialPath ? picked[2] : null;
  const selectedPath =
    manualPath !== null && files.some((f) => f.relativePath === manualPath)
      ? manualPath
      : pickDefaultScratchPath(files, initialPath);
  const selectedEntry =
    files.find((f) => f.relativePath === selectedPath) ?? null;

  const readQuery = useQuery({
    ...trpc.sessions.readScratchFile.queryOptions({
      sessionId,
      relativePath: selectedPath ?? "",
    }),
    enabled: selectedPath !== null && selectedEntry?.isBinary !== true,
  });

  const handleRefresh = () => {
    void listQuery.refetch();
    if (selectedPath !== null && selectedEntry?.isBinary !== true) {
      void readQuery.refetch();
    }
  };

  return (
    <LoadingBlock
      values={{ list: Loaded.fromQuery(listQuery) }}
      fallback={
        <div className="iris-wb-empty">
          <p className="iris-message-meta">Loading workspace files…</p>
        </div>
      }
      renderError={(errors) => (
        <ScratchErrorState errors={errors} onRetry={handleRefresh} />
      )}
    >
      {({ list }, meta) => {
        if (list.files.length === 0) {
          return (
            <div className="iris-wb-empty">
              <FolderOpen size={26} aria-hidden="true" />
              <p>
                No workspace files in this chat yet. Scratch scripts,
                checklists, and notes created by Iris appear here.
              </p>
              <button
                type="button"
                className="iris-btn iris-btn-sm"
                onClick={handleRefresh}
              >
                <RotateCw size={13} aria-hidden="true" /> Refresh
              </button>
            </div>
          );
        }
        return (
          <div className="iris-scratch-browser">
            {meta.errors.length > 0 ? (
              <div className="iris-status-banner">
                Showing cached workspace files; refresh failed.
              </div>
            ) : null}
            <div className="iris-scratch-layout">
              <ScratchFilePicker
                files={list.files}
                selectedPath={selectedPath}
                isFetching={listQuery.isFetching || readQuery.isFetching}
                onSelect={(relativePath) => {
                  setPicked([sessionId, initialPath, relativePath]);
                }}
                onRefresh={handleRefresh}
              />
              {selectedEntry === null ? null : (
                <ScratchPreviewPane
                  sessionId={sessionId}
                  entry={selectedEntry}
                  readQuery={readQuery}
                />
              )}
            </div>
          </div>
        );
      }}
    </LoadingBlock>
  );
}
