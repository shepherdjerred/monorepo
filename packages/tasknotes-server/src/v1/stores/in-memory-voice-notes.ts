import {
  Priority,
  type VoiceNote,
  VoiceNoteStatus,
  type VoiceNoteSuggestedTask,
} from "../../protocol/generated.ts";
import { inferDeleteOrRestoreAction } from "../audit-diff.ts";
import { findSuggestedTargetProjectId } from "../mappers.ts";
import {
  formatIso,
  queryStoredEntries,
  setOrDelete,
} from "./in-memory-helpers.ts";
import {
  createInMemoryProject,
  getOwnedInMemoryItem,
  type InMemorySecondaryCtx,
  listInMemoryProjects,
} from "./in-memory-secondary.ts";
import { createInMemoryTask, getInMemoryTask } from "./in-memory-tasks.ts";
import { recordInMemoryMutation } from "./in-memory-tokens-audit.ts";
import {
  type CreateVoiceNoteInput,
  type CreateVoiceNoteResult,
  EntityConflictError,
  EntityNotFoundError,
  type ListVoiceNotesFilter,
  type PendingVoiceNoteRef,
  type PromoteVoiceNoteSuggestedTaskResult,
  type UpdateVoiceNoteInput,
  type VoiceNoteAudio,
} from "../types.ts";

function parseSuggestedDueDate(raw: string | undefined): Date | undefined {
  if (raw === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return undefined;
  }
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function applyVoiceNoteUpdate(
  note: VoiceNote,
  data: UpdateVoiceNoteInput,
): void {
  if (data.title !== undefined) {
    note.title = data.title;
  }
  if (data.summary !== undefined) {
    note.summary = data.summary;
  }
  if (data.transcript !== undefined) {
    note.transcript = data.transcript;
  }
  if (data.rawTranscript !== undefined) {
    note.raw_transcript = data.rawTranscript;
  }
  if (data.status !== undefined) {
    note.status = data.status;
  }
  setOrDelete(note, "error_message", data.errorMessage);
  if (data.durationSeconds !== undefined) {
    note.duration_seconds = data.durationSeconds;
  }
  if (data.tags !== undefined) {
    note.tags = [...data.tags];
  }
  if (data.suggestedTasks !== undefined) {
    note.suggested_tasks = structuredClone(data.suggestedTasks);
  }
  setOrDelete(note, "processed_at", formatIso(data.processedAt));
  if (data.isArchived !== undefined) {
    note.is_archived = data.isArchived;
  }
  if (data.isDeleted !== undefined) {
    note.is_deleted = data.isDeleted;
  }
}

export function createInMemoryVoiceNote(
  ctx: InMemorySecondaryCtx,
  audioMap: Map<string, VoiceNoteAudio>,
  data: CreateVoiceNoteInput,
): CreateVoiceNoteResult {
  if (data.id !== undefined && data.id !== "") {
    const existing = ctx.voiceNotes.get(data.id);
    if (existing !== undefined) {
      if (existing.userId !== data.userId) {
        throw new EntityConflictError("VoiceNote", data.id);
      }
      return { voiceNote: structuredClone(existing.value), created: false };
    }
  }

  const id = data.id ?? crypto.randomUUID();
  const now = ctx.clock.now();
  const nowIso = now.toISOString();
  const note: VoiceNote = {
    id,
    user_id: data.userId,
    title: data.title ?? "",
    summary: data.summary ?? "",
    transcript: data.transcript ?? "",
    raw_transcript: data.rawTranscript ?? "",
    status: data.status ?? VoiceNoteStatus.Processing,
    duration_seconds: data.durationSeconds ?? 0,
    audio_mime_type: data.audioMimeType,
    audio_byte_size: data.audioByteSize,
    source_device: data.sourceDevice ?? "unknown",
    tags: [...(data.tags ?? [])],
    suggested_tasks: structuredClone(data.suggestedTasks ?? []),
    recorded_at: (data.recordedAt ?? now).toISOString(),
    is_archived: false,
    is_deleted: false,
    created_at: nowIso,
    updated_at: nowIso,
  };
  if (data.errorMessage !== undefined && data.errorMessage !== null) {
    note.error_message = data.errorMessage;
  }

  const syncSeq = ctx.nextSyncSeq(data.userId);
  ctx.voiceNotes.set(id, {
    value: note,
    userId: data.userId,
    updatedAt: now,
    syncSeq,
  });
  audioMap.set(id, {
    audioBytes: Uint8Array.from(data.audioBytes),
    audioMimeType: data.audioMimeType,
    audioByteSize: data.audioByteSize,
  });

  const cloned = structuredClone(note);
  recordInMemoryMutation(ctx.mutationEvents, ctx.clock, {
    userId: data.userId,
    syncSeq,
    entityType: "voice_note",
    entityId: id,
    action: ctx.audit?.actionHint ?? "create",
    audit: ctx.audit,
    before: null,
    after: cloned,
    onCommit: ctx.onCommit,
  });
  return { voiceNote: cloned, created: true };
}

export function updateInMemoryVoiceNote(
  ctx: InMemorySecondaryCtx,
  id: string,
  userId: string,
  data: UpdateVoiceNoteInput,
): VoiceNote | null {
  return ctx.mutateWithAudit({
    map: ctx.voiceNotes,
    id,
    userId,
    entityType: "voice_note",
    resolveAction: (before, after) =>
      inferDeleteOrRestoreAction(
        before.is_deleted,
        after.is_deleted,
        ctx.audit?.actionHint,
      ),
    mutate: (note, nowIso) => {
      applyVoiceNoteUpdate(note, data);
      note.updated_at = nowIso;
    },
  });
}

export function getInMemoryVoiceNote(
  ctx: InMemorySecondaryCtx,
  id: string,
  userId?: string,
): VoiceNote | null {
  return getOwnedInMemoryItem(ctx.voiceNotes, id, userId);
}

export function listInMemoryVoiceNotes(
  ctx: InMemorySecondaryCtx,
  filter: ListVoiceNotesFilter,
): VoiceNote[] {
  const tag = filter.tag?.trim();
  const needle = filter.q?.trim().toLowerCase();

  const items = queryStoredEntries(ctx.voiceNotes, filter, {
    predicate: (note) => {
      if (filter.includeArchived !== true && note.is_archived) {
        return false;
      }
      if (filter.status !== undefined && note.status !== filter.status) {
        return false;
      }
      if (tag !== undefined && tag !== "" && !note.tags.includes(tag)) {
        return false;
      }
      if (needle !== undefined && needle !== "") {
        const matched =
          note.title.toLowerCase().includes(needle) ||
          note.summary.toLowerCase().includes(needle) ||
          note.transcript.toLowerCase().includes(needle) ||
          note.tags.some((t) => t.toLowerCase().includes(needle));
        if (!matched) {
          return false;
        }
      }
      return true;
    },
    compare: (a, b) =>
      Date.parse(b.recorded_at) - Date.parse(a.recorded_at) ||
      Date.parse(b.created_at) - Date.parse(a.created_at),
  });

  const start = filter.offset ?? 0;
  return filter.limit === undefined
    ? items.slice(start)
    : items.slice(start, start + filter.limit);
}

export function getInMemoryVoiceNoteAudio(
  ctx: InMemorySecondaryCtx,
  audioMap: Map<string, VoiceNoteAudio>,
  id: string,
  userId: string,
): VoiceNoteAudio | null {
  const entry = ctx.voiceNotes.get(id);
  if (entry?.userId !== userId || entry.value.is_deleted) {
    return null;
  }
  const audio = audioMap.get(id);
  if (audio === undefined) {
    return null;
  }
  return {
    audioBytes: Uint8Array.from(audio.audioBytes),
    audioMimeType: audio.audioMimeType,
    audioByteSize: audio.audioByteSize,
  };
}

export function listPendingInMemoryVoiceNoteIds(
  ctx: InMemorySecondaryCtx,
): PendingVoiceNoteRef[] {
  const pending: { id: string; userId: string; createdAt: number }[] = [];
  for (const entry of ctx.voiceNotes.values()) {
    if (
      !entry.value.is_deleted &&
      (entry.value.status === VoiceNoteStatus.Pending ||
        entry.value.status === VoiceNoteStatus.Processing)
    ) {
      pending.push({
        id: entry.value.id,
        userId: entry.userId,
        createdAt: Date.parse(entry.value.created_at),
      });
    }
  }
  pending.sort((a, b) => a.createdAt - b.createdAt);
  return pending.map(({ id, userId }) => ({ id, userId }));
}

function resolveInMemoryTargetProjectId(
  ctx: InMemorySecondaryCtx,
  userId: string,
  suggestedProjectName: string | undefined,
): string {
  const projects = listInMemoryProjects(ctx, { userId, includeDeleted: false });
  const matchedId = findSuggestedTargetProjectId(
    projects,
    suggestedProjectName,
  );
  if (matchedId !== undefined) {
    return matchedId;
  }
  const createdInbox = createInMemoryProject(
    { ...ctx, audit: undefined },
    {
      userId,
      name: "Inbox",
      isInbox: true,
    },
  );
  return createdInbox.id;
}

export function promoteInMemoryVoiceNoteSuggestedTask(
  ctx: InMemorySecondaryCtx,
  voiceNoteId: string,
  suggestedTaskId: string,
  userId: string,
): PromoteVoiceNoteSuggestedTaskResult {
  const entry = ctx.voiceNotes.get(voiceNoteId);
  if (entry?.userId !== userId || entry.value.is_deleted) {
    throw new EntityNotFoundError("VoiceNote", voiceNoteId);
  }
  const suggested = entry.value.suggested_tasks.find(
    (item) => item.id === suggestedTaskId,
  );
  if (suggested === undefined) {
    throw new EntityNotFoundError("VoiceNoteSuggestedTask", suggestedTaskId);
  }

  if (
    suggested.created_task_id !== undefined &&
    suggested.created_task_id !== ""
  ) {
    const existingTask = getInMemoryTask(
      ctx,
      suggested.created_task_id,
      userId,
    );
    if (existingTask !== null) {
      return { task: existingTask, voiceNote: structuredClone(entry.value) };
    }
  }

  const projectId = resolveInMemoryTargetProjectId(
    ctx,
    userId,
    suggested.suggested_project_name,
  );
  const task = createInMemoryTask(ctx, {
    userId,
    projectId,
    title: suggested.title,
    description: suggested.description,
    priority: suggested.suggested_priority ?? Priority.P4,
    dueDate: parseSuggestedDueDate(suggested.suggested_due_date),
  });

  const nextSuggested: VoiceNoteSuggestedTask[] =
    entry.value.suggested_tasks.map((item) =>
      item.id === suggestedTaskId
        ? { ...item, created_task_id: task.id, dismissed: false }
        : item,
    );

  const updated = ctx.mutateWithAudit({
    map: ctx.voiceNotes,
    id: voiceNoteId,
    userId,
    entityType: "voice_note",
    resolveAction: () => "update",
    mutate: (note, nowIso) => {
      note.suggested_tasks = structuredClone(nextSuggested);
      note.updated_at = nowIso;
    },
  });
  if (updated === null) {
    throw new EntityNotFoundError("VoiceNote", voiceNoteId);
  }
  return { task, voiceNote: updated };
}

export function dismissInMemoryVoiceNoteSuggestedTask(
  ctx: InMemorySecondaryCtx,
  voiceNoteId: string,
  suggestedTaskId: string,
  userId: string,
): VoiceNote {
  const entry = ctx.voiceNotes.get(voiceNoteId);
  if (entry?.userId !== userId || entry.value.is_deleted) {
    throw new EntityNotFoundError("VoiceNote", voiceNoteId);
  }
  const exists = entry.value.suggested_tasks.some(
    (item) => item.id === suggestedTaskId,
  );
  if (!exists) {
    throw new EntityNotFoundError("VoiceNoteSuggestedTask", suggestedTaskId);
  }

  const updated = ctx.mutateWithAudit({
    map: ctx.voiceNotes,
    id: voiceNoteId,
    userId,
    entityType: "voice_note",
    resolveAction: () => "update",
    mutate: (note, nowIso) => {
      note.suggested_tasks = note.suggested_tasks.map((item) =>
        item.id === suggestedTaskId ? { ...item, dismissed: true } : item,
      );
      note.updated_at = nowIso;
    },
  });
  if (updated === null) {
    throw new EntityNotFoundError("VoiceNote", voiceNoteId);
  }
  return updated;
}
