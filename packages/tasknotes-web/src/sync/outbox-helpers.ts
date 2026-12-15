import type {
  SyncCommand,
  TaskMoveEntry,
  TaskScheduleEntry,
} from "@shepherdjerred/facet-protocol";
import type { OutboxEntry } from "./workspace-storage.ts";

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
