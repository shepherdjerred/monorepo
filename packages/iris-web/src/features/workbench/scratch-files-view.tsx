import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import {
  File,
  FileCode2,
  FileSpreadsheet,
  FileText,
  Film,
  FolderOpen,
  GitBranch,
  Image as ImageIcon,
  MapPin,
  Music,
  RotateCw,
} from "lucide-react";
import { useState } from "react";
import {
  ScratchErrorState,
  ScratchPreviewPane,
} from "#src/features/workbench/scratch-file-preview.tsx";
import {
  classifyScratchPreviewKind,
  formatScratchBytes,
  isDirectMediaPreviewKind,
  pickDefaultScratchPath,
  splitFileExtension,
  type ScratchFileSummary,
} from "#src/features/workbench/scratch-files-helpers.ts";
import { useTRPC } from "#src/sync/trpc.ts";

const SCRATCH_KIND_ICON = {
  image: ImageIcon,
  video: Film,
  audio: Music,
  csv: FileSpreadsheet,
  markdown: FileText,
  mermaid: GitBranch,
  geojson: MapPin,
  pdf: FileText,
  binary: File,
  html: FileCode2,
  json: FileCode2,
  text: FileCode2,
} as const;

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
          data-iris-tooltip="Refresh workspace files"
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
          const kind = classifyScratchPreviewKind(
            file.relativePath,
            file.isBinary,
          );
          const Icon = SCRATCH_KIND_ICON[kind];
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
                  <span
                    className="iris-scratch-path"
                    data-iris-tooltip={file.relativePath}
                  >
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
  const selectedIsDirectMedia =
    selectedEntry !== null &&
    isDirectMediaPreviewKind(
      classifyScratchPreviewKind(
        selectedEntry.relativePath,
        selectedEntry.isBinary,
      ),
    );

  const readQuery = useQuery({
    ...trpc.sessions.readScratchFile.queryOptions({
      sessionId,
      relativePath: selectedPath ?? "",
    }),
    enabled: selectedPath !== null && !selectedIsDirectMedia,
  });

  const handleRefresh = () => {
    void listQuery.refetch();
    if (selectedPath !== null && !selectedIsDirectMedia) {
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
