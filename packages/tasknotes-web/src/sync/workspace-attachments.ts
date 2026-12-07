import type { VerifiedSession } from "./session.ts";
import { SyncHttpError, type SyncFetch } from "./sync.ts";
import { resolvedDraftKey } from "./workspace-state.ts";
import type { WorkspaceRecord, WorkspaceStorage } from "./workspace-storage.ts";

type AttachmentAccess = {
  workspaceKey: string;
  record: WorkspaceRecord;
  storage: WorkspaceStorage;
  session: VerifiedSession | null;
  fetchImpl?: SyncFetch | undefined;
  signal: AbortSignal;
};

function base64ToBlob(encoded: string): Blob {
  const bytes = Uint8Array.from(
    atob(encoded),
    (character) => character.codePointAt(0) ?? 0,
  );
  return new Blob([bytes], { type: "application/octet-stream" });
}

export async function loadAttachment(
  taskId: string,
  commentId: string,
  access: AttachmentAccess,
): Promise<Blob> {
  const { workspaceKey, record, storage, session, signal } = access;
  const resolvedTaskId = resolvedDraftKey(record, taskId);
  const stored = await responseAttachment({
    workspaceKey,
    record,
    storage,
    taskId: resolvedTaskId,
    commentId,
  });
  if (stored !== null) return stored;
  if (session === null)
    throw new Error("This attachment is not available on this browser.");
  const headers = new Headers({ accept: "application/octet-stream" });
  if (session.token !== "")
    headers.set("authorization", "Bearer " + session.token);
  const response = await (access.fetchImpl ?? fetch)(
    session.origin +
      "/api/v1/tasks/" +
      encodeURIComponent(resolvedTaskId) +
      "/comments/" +
      encodeURIComponent(commentId) +
      "/file",
    { headers, cache: "no-store", redirect: "error", signal },
  );
  if (!response.ok) throw new SyncHttpError(response.status);
  return await response.blob();
}

async function responseAttachment(input: {
  workspaceKey: string;
  record: WorkspaceRecord;
  storage: WorkspaceStorage;
  taskId: string;
  commentId: string;
}): Promise<Blob | null> {
  const { workspaceKey, record, storage, taskId, commentId } = input;
  const comment = record.data.tasks
    .find((task) => task.id === taskId && !task.is_deleted)
    ?.comments?.find((item) => item.id === commentId);
  if (comment?.file_name === undefined)
    throw new Error("This attachment is no longer available.");
  for (const entry of record.outbox) {
    const { command } = entry.queued;
    if (
      entry.rejection !== undefined ||
      command.type !== "TaskUpdate" ||
      command.args.id !== taskId
    )
      continue;
    const upload = command.args.append_comment;
    if (upload?.comment.id !== commentId) continue;
    if (upload.attachment_base64 !== undefined) {
      return base64ToBlob(upload.attachment_base64);
    }
    const offloaded = await storage.readAttachment(workspaceKey, commentId);
    if (offloaded !== undefined) {
      return base64ToBlob(offloaded);
    }
  }
  return null;
}
