import {
  VoiceNoteStatus,
  type VoiceNote,
  type VoiceNoteSuggestedTask,
} from "@shepherdjerred/facet-protocol";
import { includesSearch } from "#workspace/workspace.ts";

const recordedAtFormatter = new Intl.DateTimeFormat(undefined, {
  dateStyle: "medium",
  timeStyle: "short",
});

export function isVoiceNoteInFlight(note: VoiceNote): boolean {
  return (
    !note.is_deleted &&
    (note.status === VoiceNoteStatus.Pending ||
      note.status === VoiceNoteStatus.Processing)
  );
}

export function hasInFlightVoiceNotes(notes: readonly VoiceNote[]): boolean {
  return notes.some((note) => isVoiceNoteInFlight(note));
}

export function isSuggestedTaskUnreviewed(
  task: VoiceNoteSuggestedTask,
): boolean {
  return (
    !task.dismissed &&
    (task.created_task_id === undefined || task.created_task_id === "")
  );
}

export function unreviewedSuggestedTasks(
  note: VoiceNote,
): VoiceNoteSuggestedTask[] {
  return note.suggested_tasks.filter((task) => isSuggestedTaskUnreviewed(task));
}

export function voiceNotesBadgeCount(notes: readonly VoiceNote[]): number {
  let count = 0;
  for (const note of notes) {
    if (note.is_deleted || note.is_archived) continue;
    count += isVoiceNoteInFlight(note)
      ? 1
      : unreviewedSuggestedTasks(note).length;
  }
  return count;
}

export function matchesVoiceNoteSearch(
  note: VoiceNote,
  query: string,
): boolean {
  if (query.trim() === "") return true;
  return (
    includesSearch(note.title, query) ||
    includesSearch(note.summary, query) ||
    includesSearch(note.transcript, query) ||
    includesSearch(note.raw_transcript, query) ||
    note.tags.some((tag) => includesSearch(tag, query))
  );
}

export function visibleVoiceNotes(
  notes: readonly VoiceNote[],
  options: { query: string; includeArchived: boolean },
): VoiceNote[] {
  return notes
    .filter(
      (note) =>
        !note.is_deleted &&
        (options.includeArchived || !note.is_archived) &&
        matchesVoiceNoteSearch(note, options.query),
    )
    .sort((left, right) => {
      if (left.recorded_at !== right.recorded_at) {
        return left.recorded_at < right.recorded_at ? 1 : -1;
      }
      if (left.created_at !== right.created_at) {
        return left.created_at < right.created_at ? 1 : -1;
      }
      return left.id.localeCompare(right.id);
    });
}

export function voiceNoteDisplayTitle(note: VoiceNote): string {
  const trimmed = note.title.trim();
  if (trimmed !== "") return trimmed;
  if (
    note.status === VoiceNoteStatus.Pending ||
    note.status === VoiceNoteStatus.Processing
  ) {
    return "Transcribing…";
  }
  if (note.status === VoiceNoteStatus.Failed) {
    return "Failed voice note";
  }
  return "Untitled voice note";
}

export function voiceNoteStatusLabel(status: VoiceNoteStatus): string {
  switch (status) {
    case VoiceNoteStatus.Pending:
      return "Pending";
    case VoiceNoteStatus.Processing:
      return "Transcribing";
    case VoiceNoteStatus.Ready:
      return "Ready";
    case VoiceNoteStatus.Failed:
      return "Failed";
  }
}

export function formatVoiceNoteDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "0:00";
  const whole = Math.round(seconds);
  const hours = Math.floor(whole / 3600);
  const minutes = Math.floor((whole % 3600) / 60);
  const remaining = whole % 60;
  const paddedSeconds = remaining.toString().padStart(2, "0");
  if (hours > 0) {
    return `${hours.toString()}:${minutes.toString().padStart(2, "0")}:${paddedSeconds}`;
  }
  return `${minutes.toString()}:${paddedSeconds}`;
}

export function formatVoiceNoteRecordedAt(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) return iso;
  return recordedAtFormatter.format(parsed);
}
