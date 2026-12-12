import type {
  QueuedCommand,
  SyncCommand,
  SyncResponse,
  TaskMoveEntry,
  TaskScheduleEntry,
} from "@shepherdjerred/facet-protocol";
import { applyLocal, LOCAL_INBOX_ID } from "./local-projection.ts";
import { compactLocalOutbox } from "./outbox-compaction.ts";
import { mergeSync, queuedCommand } from "./sync.ts";
import {
  projectWorkspace,
  type OutboxEntry,
  type WorkspaceRecord,
} from "./workspace-storage.ts";

const ATTACHMENT_BATCH_LIMIT = 24 * 1024 * 1024;

export type PendingCommand = { command: SyncCommand; tempId?: string };

export function newEntry(
  input: PendingCommand,
  createdAt: string,
): OutboxEntry {
  const tempId = input.command.type.endsWith("Add")
    ? (input.tempId ?? crypto.randomUUID())
    : undefined;
  return {
    queued: queuedCommand(input.command, {
      uuid: crypto.randomUUID(),
      ...(tempId === undefined ? {} : { tempId }),
    }),
    createdAt,
  };
}

export function appendEntries(
  record: WorkspaceRecord,
  entries: OutboxEntry[],
): WorkspaceRecord {
  return {
    ...record,
    data: entries.reduce(
      (data, entry) => applyLocal(data, entry.queued, entry.createdAt),
      record.data,
    ),
    outbox: [...record.outbox, ...entries],
  };
}

export function remapQueued(
  queued: QueuedCommand,
  mapping: Record<string, string>,
): QueuedCommand {
  if (Object.keys(mapping).length === 0) return queued;
  const updated = structuredClone(queued);
  const args = updated.command.args;
  const remap = (id: string) =>
    Object.hasOwn(mapping, id) ? (mapping[id] ?? id) : id;
  remapReferences(args, remap);
  if ("tasks" in args) {
    for (const item of args.tasks) remapReferences(item, remap);
  }
  return updated;
}

function remapReferences(
  args: SyncCommand["args"] | TaskMoveEntry | TaskScheduleEntry,
  remap: (id: string) => string,
): void {
  if ("id" in args) args.id = remap(args.id);
  if ("section_id" in args) args.section_id = remap(args.section_id);
  if ("parent_id" in args) args.parent_id = remap(args.parent_id);
  if ("project_id" in args) args.project_id = remap(args.project_id);
  if ("label_ids" in args)
    args.label_ids = args.label_ids.map((id) => remap(id));
}

export function producedTempId(entry: OutboxEntry): string | undefined {
  if (!entry.queued.command.type.endsWith("Add")) return undefined;
  return entry.queued.temp_id ?? entry.queued.uuid;
}

function pushReference(refs: string[], value: string | undefined): void {
  if (value !== undefined && value !== "") refs.push(value);
}

function collectObjectReferences(
  args: SyncCommand["args"] | TaskMoveEntry | TaskScheduleEntry,
  refs: string[],
): void {
  if ("id" in args && typeof args.id === "string") pushReference(refs, args.id);
  if ("section_id" in args && typeof args.section_id === "string")
    pushReference(refs, args.section_id);
  if ("parent_id" in args && typeof args.parent_id === "string")
    pushReference(refs, args.parent_id);
  if ("project_id" in args && typeof args.project_id === "string")
    pushReference(refs, args.project_id);
  if ("label_ids" in args && Array.isArray(args.label_ids)) {
    for (const id of args.label_ids) pushReference(refs, id);
  }
}

export function commandReferencedIds(command: SyncCommand): string[] {
  const refs: string[] = [];
  collectObjectReferences(command.args, refs);
  if ("tasks" in command.args) {
    for (const item of command.args.tasks) collectObjectReferences(item, refs);
  }
  return refs;
}

export function entryAttachmentCommentId(
  entry: OutboxEntry,
): string | undefined {
  if (entry.attachmentCommentId !== undefined) return entry.attachmentCommentId;
  if (entry.queued.command.type !== "TaskUpdate") return undefined;
  const upload = entry.queued.command.args.append_comment;
  return upload?.attachment_base64 === undefined
    ? undefined
    : upload.comment.id;
}

function entryEncodedAttachmentBytes(entry: OutboxEntry): number {
  if (entry.attachmentEncodedBytes !== undefined) {
    return entry.attachmentEncodedBytes;
  }
  const { command } = entry.queued;
  if (command.type === "TaskUpdate") {
    return command.args.append_comment?.attachment_base64?.length ?? 0;
  }
  return 0;
}

export function activeBatchEntries(record: WorkspaceRecord): OutboxEntry[] {
  const entries: OutboxEntry[] = [];
  let encodedBytes = 0;
  for (const entry of record.outbox) {
    if (entry.rejection !== undefined) continue;
    encodedBytes += entryEncodedAttachmentBytes(entry);
    if (entries.length > 0 && encodedBytes > ATTACHMENT_BATCH_LIMIT) break;
    entries.push(entry);
  }
  return entries;
}

export function syncedAttachmentCommentIds(
  record: WorkspaceRecord,
  sent: readonly QueuedCommand[],
  response: SyncResponse,
): string[] {
  const okUuids = new Set(
    sent
      .filter(({ uuid }) => response.sync_status[uuid] === "ok")
      .map(({ uuid }) => uuid),
  );
  const commentIds: string[] = [];
  for (const entry of record.outbox) {
    if (!okUuids.has(entry.queued.uuid)) continue;
    const commentId = entryAttachmentCommentId(entry);
    if (commentId !== undefined) commentIds.push(commentId);
  }
  return commentIds;
}

export function reconcileBatch(
  record: WorkspaceRecord,
  input: {
    sent: QueuedCommand[];
    response: SyncResponse;
    resources: SyncResponse;
    now: string;
  },
): WorkspaceRecord {
  const { sent, response, resources, now } = input;
  const statuses = new Map(
    sent.map(({ uuid }) => {
      const status = Object.hasOwn(response.sync_status, uuid)
        ? response.sync_status[uuid]
        : undefined;
      if (status === undefined)
        throw new Error("The sync response did not acknowledge every change.");
      return [uuid, status];
    }),
  );
  const mapping = { ...record.tempIdMapping, ...response.temp_id_mapping };
  const drafts = Object.fromEntries(
    Object.entries(record.drafts).map(([key, draft]) => [
      Object.hasOwn(response.temp_id_mapping, key)
        ? (response.temp_id_mapping[key] ?? key)
        : key,
      draft,
    ]),
  );
  const outbox = record.outbox.flatMap((entry) => {
    const status = statuses.get(entry.queued.uuid);
    if (status === "ok") return [];
    const queued = remapQueued(entry.queued, response.temp_id_mapping);
    return [
      {
        ...entry,
        queued,
        ...(status === undefined ? {} : { rejection: status }),
      },
    ];
  });
  return projectWorkspace({
    ...record,
    base: mergeSync(record.base, resources),
    outbox,
    tempIdMapping: mapping,
    lastSyncedAt: now,
    drafts,
  });
}

export function attachLocalEntriesWithCleanup(
  local: WorkspaceRecord,
  connected: WorkspaceRecord,
): { record: WorkspaceRecord; droppedAttachmentCommentIds: string[] } {
  const inbox = connected.base.projects.find(
    (item) => item.is_inbox && !item.is_deleted,
  );
  if (inbox === undefined)
    throw new Error("The connected workspace has no Inbox.");
  const mapping = { ...connected.tempIdMapping, [LOCAL_INBOX_ID]: inbox.id };
  const known = new Set(connected.outbox.map((item) => item.queued.uuid));
  const compacted = compactLocalOutbox(local.outbox);
  const transferred = compacted.entries
    .filter((item) => !known.has(item.queued.uuid))
    .map((item) => ({ ...item, queued: remapQueued(item.queued, mapping) }));
  return {
    record: projectWorkspace({
      ...connected,
      outbox: [...connected.outbox, ...transferred],
      tempIdMapping: mapping,
      drafts: { ...connected.drafts, ...local.drafts },
    }),
    droppedAttachmentCommentIds: compacted.droppedAttachmentCommentIds,
  };
}
