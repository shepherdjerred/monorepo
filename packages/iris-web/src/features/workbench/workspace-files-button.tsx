import { useQuery } from "@tanstack/react-query";
import { FolderOpen } from "lucide-react";
import { useWorkbench } from "#src/features/workbench/workbench-context.tsx";
import { useTRPC } from "#src/sync/trpc.ts";

export function WorkspaceFilesButton({
  sessionId,
  mobile,
}: {
  readonly sessionId: string;
  readonly mobile: boolean;
}) {
  const trpc = useTRPC();
  const { item, openWorkbench, closeWorkbench } = useWorkbench();
  const isChatRoute = sessionId === "home" || sessionId.startsWith("topic-");

  const filesQuery = useQuery({
    ...trpc.sessions.listScratchFiles.queryOptions({ sessionId }),
    enabled: isChatRoute,
    staleTime: 15_000,
  });

  const count = filesQuery.data?.files.length ?? 0;
  if (!isChatRoute || count === 0) return null;

  const isOpen = item?.kind === "scratch_files" && item.sessionId === sessionId;
  const label = `Workspace files (${String(count)})`;

  return (
    <button
      type="button"
      className="iris-quiet-btn iris-scratch-files-btn"
      aria-label={mobile ? label : undefined}
      aria-pressed={isOpen}
      data-iris-tooltip={isOpen ? "Close workspace files" : label}
      onClick={() => {
        if (isOpen) {
          closeWorkbench();
          return;
        }
        openWorkbench({
          kind: "scratch_files",
          sessionId,
          title: "Workspace files",
        });
      }}
    >
      <FolderOpen size={14} aria-hidden="true" />
      {mobile ? null : <span>Files</span>}
      <span className="iris-pill">{count}</span>
    </button>
  );
}
