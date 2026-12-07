import type { Task, VoiceNote } from "@shepherdjerred/facet-protocol";
import type { VerifiedSession } from "./session.ts";
import type { SyncFetch } from "./sync.ts";
import {
  createVoiceNotesApi,
  type VoiceNotePatch,
  type VoiceNoteUploadMetadata,
} from "./voice-notes-api.ts";
import { projectWorkspace, type WorkspaceRecord } from "./workspace-storage.ts";

function upsertById<T extends { id: string }>(
  items: readonly T[],
  next: T,
): T[] {
  return items.some((existing) => existing.id === next.id)
    ? items.map((existing) => (existing.id === next.id ? next : existing))
    : [...items, next];
}

export function upsertVoiceNoteRecord(
  record: WorkspaceRecord,
  note: VoiceNote,
): WorkspaceRecord {
  return projectWorkspace({
    ...record,
    base: {
      ...record.base,
      voiceNotes: upsertById(record.base.voiceNotes, note),
    },
  });
}

export function mergePromotedVoiceNoteRecord(
  record: WorkspaceRecord,
  task: Task,
  voiceNote: VoiceNote,
): WorkspaceRecord {
  return projectWorkspace({
    ...record,
    base: {
      ...record.base,
      tasks: upsertById(record.base.tasks, task),
      voiceNotes: upsertById(record.base.voiceNotes, voiceNote),
    },
  });
}

export function markVoiceNoteDeletedRecord(
  record: WorkspaceRecord,
  id: string,
  now: string,
): WorkspaceRecord {
  return projectWorkspace({
    ...record,
    base: {
      ...record.base,
      voiceNotes: record.base.voiceNotes.map((existing) =>
        existing.id === id
          ? { ...existing, is_deleted: true, updated_at: now }
          : existing,
      ),
    },
  });
}

type VoiceNotesContext = {
  requireSession: (write: boolean) => VerifiedSession;
  signal: () => AbortSignal;
  fetchImpl?: SyncFetch | undefined;
  mutate: (
    transform: (record: WorkspaceRecord) => WorkspaceRecord,
  ) => Promise<void>;
};

export function createWorkspaceVoiceNotes(context: VoiceNotesContext) {
  function transport(write: boolean) {
    const session = context.requireSession(write);
    return {
      session,
      api: createVoiceNotesApi({
        signal: context.signal(),
        fetchImpl: context.fetchImpl,
      }),
    };
  }

  function upsert(note: VoiceNote): Promise<void> {
    return context.mutate((record) => upsertVoiceNoteRecord(record, note));
  }

  function mergePromoted(task: Task, voiceNote: VoiceNote): Promise<void> {
    return context.mutate((record) =>
      mergePromotedVoiceNoteRecord(record, task, voiceNote),
    );
  }

  function markDeleted(id: string): Promise<void> {
    const now = new Date().toISOString();
    return context.mutate((record) =>
      markVoiceNoteDeletedRecord(record, id, now),
    );
  }

  return {
    upsert,
    mergePromoted,
    markDeleted,
    audio(id: string, signal?: AbortSignal): Promise<Blob> {
      const { session, api } = transport(false);
      return api.fetchAudioBlob(session.origin, session.token, id, signal);
    },
    async promoteTask(
      voiceNoteId: string,
      suggestedId: string,
    ): Promise<{ task: Task; voice_note: VoiceNote }> {
      const { session, api } = transport(true);
      const result = await api.promoteSuggestedTask(
        session.origin,
        session.token,
        voiceNoteId,
        suggestedId,
      );
      await mergePromoted(result.task, result.voice_note);
      return result;
    },
    async dismissTask(
      voiceNoteId: string,
      suggestedId: string,
    ): Promise<VoiceNote> {
      const { session, api } = transport(true);
      const updated = await api.dismissSuggestedTask(
        session.origin,
        session.token,
        voiceNoteId,
        suggestedId,
      );
      await upsert(updated);
      return updated;
    },
    async reprocess(id: string): Promise<VoiceNote> {
      const { session, api } = transport(true);
      const updated = await api.reprocess(session.origin, session.token, id);
      await upsert(updated);
      return updated;
    },
    async update(id: string, patch: VoiceNotePatch): Promise<VoiceNote> {
      const { session, api } = transport(true);
      const updated = await api.update(
        session.origin,
        session.token,
        id,
        patch,
      );
      await upsert(updated);
      return updated;
    },
    async remove(id: string): Promise<void> {
      const { session, api } = transport(true);
      await api.remove(session.origin, session.token, id);
      await markDeleted(id);
    },
    async upload(
      file: File,
      metadata?: VoiceNoteUploadMetadata,
    ): Promise<VoiceNote> {
      const { session, api } = transport(true);
      const created = await api.uploadFile(
        session.origin,
        session.token,
        file,
        metadata,
      );
      await upsert(created);
      return created;
    },
  };
}
