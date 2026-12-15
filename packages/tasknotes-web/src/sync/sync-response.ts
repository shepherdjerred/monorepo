import {
  Priority,
  RecurrenceBasis,
  VoiceNoteStatus,
} from "@shepherdjerred/facet-protocol";
import { z } from "zod";

const PrioritySchema = z.enum(Priority);
const VoiceNoteStatusSchema = z.enum(VoiceNoteStatus);

const TaskCommentSchema = z.object({
  id: z.string(),
  body: z.string(),
  created_at: z.string(),
  file_name: z.exactOptional(z.string()),
});

export const TaskSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  project_id: z.string(),
  section_id: z.exactOptional(z.string()),
  parent_id: z.exactOptional(z.string()),
  title: z.string(),
  description: z.string(),
  priority: PrioritySchema,
  child_order: z.number(),
  due_date: z.exactOptional(z.string()),
  due_datetime: z.exactOptional(z.string()),
  due_timezone: z.exactOptional(z.string()),
  due_string: z.exactOptional(z.string()),
  is_recurring: z.boolean(),
  recurrence_rule: z.exactOptional(z.string()),
  label_ids: z.array(z.string()),
  completed: z.boolean(),
  completed_at: z.exactOptional(z.string()),
  is_deleted: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
  comments: z.exactOptional(z.array(TaskCommentSchema)),
  deadline: z.exactOptional(z.string()),
  recurrence_basis: z.exactOptional(z.enum(RecurrenceBasis)),
});

const ProjectSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  name: z.string(),
  color: z.string(),
  parent_id: z.exactOptional(z.string()),
  child_order: z.number(),
  is_inbox: z.boolean(),
  is_favorite: z.boolean(),
  is_archived: z.boolean(),
  is_deleted: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

const SectionSchema = z.object({
  id: z.string(),
  project_id: z.string(),
  user_id: z.string(),
  name: z.string(),
  section_order: z.number(),
  is_archived: z.boolean(),
  is_deleted: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

const LabelSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  name: z.string(),
  color: z.string(),
  item_order: z.number(),
  is_favorite: z.boolean(),
  is_deleted: z.boolean(),
});

const FilterSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  name: z.string(),
  query: z.string(),
  color: z.string(),
  item_order: z.number(),
  is_favorite: z.boolean(),
  is_deleted: z.boolean(),
});

export const VoiceNoteSuggestedTaskSchema = z.object({
  id: z.string(),
  title: z.string(),
  description: z.string(),
  suggested_project_name: z.exactOptional(z.string()),
  suggested_due_date: z.exactOptional(z.string()),
  suggested_priority: z.exactOptional(PrioritySchema),
  created_task_id: z.exactOptional(z.string()),
  dismissed: z.boolean(),
});

export const VoiceNoteSchema = z.object({
  id: z.string(),
  user_id: z.string(),
  title: z.string(),
  summary: z.string(),
  transcript: z.string(),
  raw_transcript: z.string(),
  status: VoiceNoteStatusSchema,
  error_message: z.exactOptional(z.string()),
  duration_seconds: z.number(),
  audio_mime_type: z.string(),
  audio_byte_size: z.number(),
  source_device: z.string(),
  tags: z.array(z.string()),
  suggested_tasks: z.array(VoiceNoteSuggestedTaskSchema),
  recorded_at: z.string(),
  processed_at: z.exactOptional(z.string()),
  is_archived: z.boolean(),
  is_deleted: z.boolean(),
  created_at: z.string(),
  updated_at: z.string(),
});

export const WorkspaceResourcesSchema = z.object({
  tasks: z.array(TaskSchema),
  projects: z.array(ProjectSchema),
  sections: z.array(SectionSchema),
  labels: z.array(LabelSchema),
  filters: z.array(FilterSchema),
});

export const SyncResponseSchema = z.object({
  ...WorkspaceResourcesSchema.shape,
  sync_token: z.string(),
  full_sync: z.boolean(),
  temp_id_mapping: z.record(z.string(), z.string()),
  sync_status: z.record(z.string(), z.string()),
  voice_notes: z.exactOptional(z.array(VoiceNoteSchema)),
});

export const VoiceNoteResponseSchema = VoiceNoteSchema;

export const PromoteVoiceNoteResponseSchema = z.object({
  task: TaskSchema,
  voice_note: VoiceNoteSchema,
});
