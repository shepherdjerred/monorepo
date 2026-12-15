import type {
  QueuedCommand,
  SyncCommand,
} from "@shepherdjerred/facet-protocol";
import { z } from "zod";
import { applyLocal, LOCAL_INBOX_ID } from "./local-projection.ts";
import { VoiceNoteSchema, WorkspaceResourcesSchema } from "./sync-response.ts";
import { emptyWorkspace, type WorkspaceData } from "./sync.ts";

export const LOCAL_WORKSPACE_KEY = "local";

export type OutboxEntry = {
  queued: QueuedCommand;
  createdAt: string;
  rejection?: string;
  attachmentCommentId?: string;
  attachmentEncodedBytes?: number;
};

export type RejectedChange = {
  uuid: string;
  command: SyncCommand;
  error: string;
  actionLabel: string;
  targetTitle?: string;
  cleanError: string;
  blockedByUuid?: string;
  cascadeHint?: string;
  dependentCount: number;
};

export type WorkspaceRecord = {
  version: 1;
  base: WorkspaceData;
  data: WorkspaceData;
  outbox: OutboxEntry[];
  tempIdMapping: Record<string, string>;
  lastSyncedAt: string | null;
  drafts: Record<string, unknown>;
};

export const StoredDraftRowSchema = z.object({
  workspaceKey: z.string(),
  draftKey: z.string(),
  value: z.unknown(),
});

export type StoredDraftRow = z.infer<typeof StoredDraftRowSchema>;

export const StoredAttachmentRowSchema = z.object({
  workspaceKey: z.string(),
  commentId: z.string(),
  base64: z.string(),
});

export type StoredAttachmentRow = z.infer<typeof StoredAttachmentRowSchema>;

export function draftStorageKey(
  workspaceKey: string,
  draftKey: string,
): string {
  return JSON.stringify([workspaceKey, draftKey]);
}

export function attachmentStorageKey(
  workspaceKey: string,
  commentId: string,
): string {
  return JSON.stringify([workspaceKey, commentId]);
}

export function createWorkspace(
  local = false,
  now = new Date().toISOString(),
): WorkspaceRecord {
  const base = emptyWorkspace();
  if (local) {
    base.projects.push({
      id: LOCAL_INBOX_ID,
      user_id: "",
      name: "Inbox",
      color: "gray",
      child_order: 0,
      is_inbox: true,
      is_favorite: false,
      is_archived: false,
      is_deleted: false,
      created_at: now,
      updated_at: now,
    });
  }
  return {
    version: 1,
    base,
    data: base,
    outbox: [],
    tempIdMapping: {},
    lastSyncedAt: null,
    drafts: {},
  };
}

export function projectWorkspace(record: WorkspaceRecord): WorkspaceRecord {
  return {
    ...record,
    data: record.outbox.reduce(
      (data, entry) =>
        entry.rejection === undefined
          ? applyLocal(data, entry.queued, entry.createdAt)
          : data,
      record.base,
    ),
  };
}

export function stripEntryAttachment(entry: OutboxEntry): {
  entry: OutboxEntry;
  attachment?: { commentId: string; base64: string };
} {
  const { command } = entry.queued;
  if (command.type !== "TaskUpdate") return { entry };
  const upload = command.args.append_comment;
  if (upload?.attachment_base64 === undefined) return { entry };
  const { attachment_base64: base64, ...restUpload } = upload;
  const commentId = upload.comment.id;
  return {
    entry: {
      ...entry,
      queued: {
        ...entry.queued,
        command: {
          ...command,
          args: {
            ...command.args,
            append_comment: restUpload,
          },
        },
      },
      attachmentCommentId: commentId,
      attachmentEncodedBytes: base64.length,
    },
    attachment: { commentId, base64 },
  };
}

export type WorkspaceStorage = {
  read: (key: string) => Promise<WorkspaceRecord | undefined>;
  update: (
    keys: string[],
    transform: (read: Map<string, WorkspaceRecord>) => void,
  ) => Promise<void>;
  readDraft: (workspaceKey: string, draftKey: string) => Promise<unknown>;
  writeDraft: (
    workspaceKey: string,
    draftKey: string,
    value: unknown,
  ) => Promise<void>;
  deleteDraft: (workspaceKey: string, draftKey: string) => Promise<void>;
  remapDrafts: (
    workspaceKey: string,
    mapping: Record<string, string>,
  ) => Promise<void>;
  moveDrafts: (
    fromWorkspaceKey: string,
    toWorkspaceKey: string,
  ) => Promise<void>;
  clearWorkspaceDrafts: (workspaceKey: string) => Promise<void>;
  readAttachment: (
    workspaceKey: string,
    commentId: string,
  ) => Promise<string | undefined>;
  writeAttachment: (
    workspaceKey: string,
    commentId: string,
    base64: string,
  ) => Promise<void>;
  deleteAttachments: (
    workspaceKey: string,
    commentIds: readonly string[],
  ) => Promise<void>;
  moveAttachments: (
    fromWorkspaceKey: string,
    toWorkspaceKey: string,
  ) => Promise<void>;
  clearWorkspaceAttachments: (workspaceKey: string) => Promise<void>;
};

const RETIRED_COMMANDS = new Set([
  "ReminderAdd",
  "ReminderUpdate",
  "ReminderDelete",
]);

const RawOutboxEntrySchema = z.object({
  queued: z.object({
    uuid: z.string(),
    temp_id: z.exactOptional(z.string()),
    command: z.object({
      type: z.string(),
      args: z.record(z.string(), z.unknown()),
    }),
  }),
  createdAt: z.string(),
  rejection: z.exactOptional(z.string()),
  attachmentCommentId: z.exactOptional(z.string()),
  attachmentEncodedBytes: z.exactOptional(z.number()),
});

const OutboxEntrySchema = z.custom<OutboxEntry>(
  (value) => RawOutboxEntrySchema.safeParse(value).success,
);

const WorkspaceDataSchema = WorkspaceResourcesSchema.extend({
  syncToken: z.exactOptional(z.string()),
  voiceNotes: z.exactOptional(z.array(VoiceNoteSchema)),
});

const WorkspaceRecordShape = z.object({
  version: z.literal(1),
  base: WorkspaceDataSchema,
  data: WorkspaceDataSchema,
  outbox: z.array(RawOutboxEntrySchema),
  tempIdMapping: z.record(z.string(), z.string()),
  lastSyncedAt: z.string().nullable(),
  drafts: z.record(z.string(), z.unknown()).default({}),
});

function normalizeWorkspaceData(
  data: z.output<typeof WorkspaceDataSchema>,
): WorkspaceData {
  const { voiceNotes, ...rest } = data;
  return { ...rest, voiceNotes: voiceNotes ?? [] };
}

export function parseStoredWorkspaceRecord(
  value: unknown,
): WorkspaceRecord | undefined {
  if (value === undefined) return undefined;
  const parsed = WorkspaceRecordShape.safeParse(value);
  if (!parsed.success)
    throw new Error(
      "Facet could not read its saved workspace on this browser.",
    );
  const outbox: OutboxEntry[] = [];
  for (const entry of parsed.data.outbox) {
    if (RETIRED_COMMANDS.has(entry.queued.command.type)) continue;
    const validated = OutboxEntrySchema.safeParse(entry);
    if (validated.success) outbox.push(validated.data);
  }
  return {
    version: parsed.data.version,
    base: normalizeWorkspaceData(parsed.data.base),
    data: normalizeWorkspaceData(parsed.data.data),
    outbox,
    tempIdMapping: parsed.data.tempIdMapping,
    lastSyncedAt: parsed.data.lastSyncedAt,
    drafts: parsed.data.drafts,
  };
}

export function migrateWorkspaceRecordV1ToV2(
  workspaceKey: string,
  raw: unknown,
): {
  record: WorkspaceRecord;
  drafts: StoredDraftRow[];
  attachments: StoredAttachmentRow[];
  changed: boolean;
} | null {
  let record: WorkspaceRecord | undefined;
  try {
    record = parseStoredWorkspaceRecord(raw);
  } catch {
    return null;
  }
  if (record === undefined) return null;
  const drafts: StoredDraftRow[] = [];
  const attachments: StoredAttachmentRow[] = [];
  let changed = false;
  for (const [draftKey, value] of Object.entries(record.drafts)) {
    drafts.push({ workspaceKey, draftKey, value });
    changed = true;
  }
  const nextOutbox: OutboxEntry[] = [];
  for (const entry of record.outbox) {
    const stripped = stripEntryAttachment(entry);
    nextOutbox.push(stripped.entry);
    if (stripped.attachment !== undefined) {
      attachments.push({
        workspaceKey,
        commentId: stripped.attachment.commentId,
        base64: stripped.attachment.base64,
      });
      changed = true;
    }
  }
  return {
    record: changed ? { ...record, drafts: {}, outbox: nextOutbox } : record,
    drafts,
    attachments,
    changed,
  };
}
