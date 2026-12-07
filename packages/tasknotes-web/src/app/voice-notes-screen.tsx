import type { WorkspaceData } from "#sync/sync.ts";
import type { VoiceNotePatch } from "#sync/voice-notes-api.ts";
import { workspaceEngine } from "#sync/workspace-engine.ts";
import type { WorkspaceSnapshot } from "#sync/workspace-state.ts";
import { VoiceNotesView } from "#workspace/voice-notes/voice-notes.tsx";
import { changeQuery, voiceNotePath } from "./routes.ts";

function loadVoiceNoteAudio(id: string, signal: AbortSignal): Promise<Blob> {
  return workspaceEngine.voiceNotes.audio(id, signal);
}

function promoteVoiceNoteTask(voiceNoteId: string, suggestedId: string) {
  return workspaceEngine.voiceNotes.promoteTask(voiceNoteId, suggestedId);
}

function dismissVoiceNoteTask(voiceNoteId: string, suggestedId: string) {
  return workspaceEngine.voiceNotes.dismissTask(voiceNoteId, suggestedId);
}

function reprocessVoiceNote(id: string) {
  return workspaceEngine.voiceNotes.reprocess(id);
}

function updateVoiceNote(id: string, patch: VoiceNotePatch) {
  return workspaceEngine.voiceNotes.update(id, patch);
}

function deleteVoiceNote(id: string) {
  return workspaceEngine.voiceNotes.remove(id);
}

function uploadVoiceNote(file: File) {
  return workspaceEngine.voiceNotes.upload(file);
}

function pollVoiceNoteSync(): Promise<void> {
  return workspaceEngine.syncNow();
}

export function voiceNoteTaskLinkPath(
  data: WorkspaceData,
  taskId: string,
): string {
  const targetTask = data.tasks.find(
    (item) => item.id === taskId && !item.is_deleted,
  );
  const targetProject =
    targetTask === undefined
      ? undefined
      : data.projects.find(
          (item) => item.id === targetTask.project_id && !item.is_deleted,
        );
  const basePath =
    targetProject !== undefined && !targetProject.is_inbox
      ? `/projects/${encodeURIComponent(targetProject.id)}`
      : "/inbox";
  return changeQuery(basePath, "", { task: taskId });
}

export function VoiceNotesScreen(props: {
  snapshot: WorkspaceSnapshot;
  selectedNoteId: string | null;
  onNavigate: (path: string) => void;
}) {
  const { snapshot, selectedNoteId, onNavigate } = props;
  return (
    <VoiceNotesView
      data={snapshot.data}
      profileKey={snapshot.profile?.key ?? "local"}
      isConnected={snapshot.profile?.kind === "connected"}
      canWrite={snapshot.canWrite}
      selectedNoteId={selectedNoteId}
      noteHref={voiceNotePath}
      taskHrefById={(id) => voiceNoteTaskLinkPath(snapshot.data, id)}
      onSelectNote={(noteId) => {
        onNavigate(voiceNotePath(noteId));
      }}
      onOpenTaskById={(id) => {
        onNavigate(voiceNoteTaskLinkPath(snapshot.data, id));
      }}
      onLoadAudio={loadVoiceNoteAudio}
      onPromoteSuggestedTask={promoteVoiceNoteTask}
      onDismissSuggestedTask={dismissVoiceNoteTask}
      onReprocess={reprocessVoiceNote}
      onUpdate={updateVoiceNote}
      onDelete={deleteVoiceNote}
      onUploadAudio={uploadVoiceNote}
      onPollSync={pollVoiceNoteSync}
    />
  );
}
