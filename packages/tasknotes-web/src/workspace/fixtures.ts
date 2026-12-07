import {
  Priority,
  VoiceNoteStatus,
  type Label,
  type Project,
  type Section,
  type Task,
  type VoiceNote,
} from "@shepherdjerred/facet-protocol";
import { emptyWorkspace, type WorkspaceData } from "#sync/sync.ts";

export function task(
  overrides: Partial<Task> & Pick<Task, "id" | "title">,
): Task {
  return {
    user_id: "user",
    project_id: "inbox",
    description: "",
    priority: Priority.P4,
    child_order: 0,
    is_recurring: false,
    label_ids: [],
    completed: false,
    is_deleted: false,
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

export function project(
  overrides: Partial<Project> & Pick<Project, "id" | "name">,
): Project {
  return {
    user_id: "user",
    color: "gray",
    child_order: 0,
    is_inbox: false,
    is_favorite: false,
    is_archived: false,
    is_deleted: false,
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

export function section(
  overrides: Partial<Section> & Pick<Section, "id" | "name" | "project_id">,
): Section {
  return {
    user_id: "user",
    section_order: 0,
    is_archived: false,
    is_deleted: false,
    created_at: "2026-11-01T00:00:00.000Z",
    updated_at: "2026-11-01T00:00:00.000Z",
    ...overrides,
  };
}

export function label(
  overrides: Partial<Label> & Pick<Label, "id" | "name">,
): Label {
  return {
    user_id: "user",
    color: "blue",
    item_order: 0,
    is_favorite: false,
    is_deleted: false,
    ...overrides,
  };
}

export function voiceNote(
  overrides: Partial<VoiceNote> & Pick<VoiceNote, "id">,
): VoiceNote {
  return {
    user_id: "user",
    title: "Weekly standup notes",
    summary: "Discussed shipping voice notes and roadmap tasks.",
    transcript: "We need to finish voice notes and ship the update.",
    raw_transcript: "uh we need to finish voice notes and ship the update",
    status: VoiceNoteStatus.Ready,
    duration_seconds: 95,
    audio_mime_type: "audio/mp4",
    audio_byte_size: 16_384,
    source_device: "iPhone",
    tags: ["work", "roadmap"],
    suggested_tasks: [],
    recorded_at: "2026-11-25T16:30:00.000Z",
    processed_at: "2026-11-25T16:31:00.000Z",
    is_archived: false,
    is_deleted: false,
    created_at: "2026-11-25T16:30:00.000Z",
    updated_at: "2026-11-25T16:31:00.000Z",
    ...overrides,
  };
}

export function workspace(input: Partial<WorkspaceData> = {}): WorkspaceData {
  return { ...emptyWorkspace(), ...input };
}
