import { z } from "zod";
import {
  tasksCreatedTotal,
  tasksDeletedTotal,
  tasksUpdatedTotal,
} from "../metrics.ts";
import {
  type Filter,
  type Label,
  Priority,
  RecurrenceBasis,
  type Project,
  type Reminder,
  type Section,
  type Task,
  type VoiceNote,
  VoiceNoteStatus,
  type VoiceNoteSuggestedTask,
} from "../protocol/generated.ts";

export function recordTaskMutationMetric(
  kind: "created" | "updated" | "deleted",
): void {
  if (kind === "created") {
    tasksCreatedTotal.inc();
    return;
  }
  if (kind === "deleted") {
    tasksDeletedTotal.inc();
    return;
  }
  tasksUpdatedTotal.inc();
}

export function parsePriority(priority: string | undefined): Priority {
  if (priority === Priority.P1) {
    return Priority.P1;
  }
  if (priority === Priority.P2) {
    return Priority.P2;
  }
  return priority === Priority.P3 ? Priority.P3 : Priority.P4;
}

function applyTaskDates(
  result: Task,
  p: {
    dueDate: Date | null;
    dueDatetime: Date | null;
    completedAt: Date | null;
  },
): void {
  if (p.dueDate !== null) {
    const formatted = p.dueDate.toISOString().split("T")[0];
    if (formatted !== undefined && formatted !== "") {
      result.due_date = formatted;
    }
  }
  if (p.dueDatetime !== null) {
    result.due_datetime = p.dueDatetime.toISOString();
  }
  if (p.completedAt !== null) {
    result.completed_at = p.completedAt.toISOString();
  }
}

function applyTaskStrings(
  result: Task,
  p: {
    sectionId: string | null;
    parentId: string | null;
    dueTimezone: string | null;
    dueString: string | null;
    recurrenceRule: string | null;
  },
): void {
  if (p.sectionId !== null && p.sectionId !== "") {
    result.section_id = p.sectionId;
  }
  if (p.parentId !== null && p.parentId !== "") {
    result.parent_id = p.parentId;
  }
  if (p.dueTimezone !== null && p.dueTimezone !== "") {
    result.due_timezone = p.dueTimezone;
  }
  if (p.dueString !== null && p.dueString !== "") {
    result.due_string = p.dueString;
  }
  if (p.recurrenceRule !== null && p.recurrenceRule !== "") {
    result.recurrence_rule = p.recurrenceRule;
  }
}

export function toProtocolTask(
  p: {
    id: string;
    userId: string;
    projectId: string;
    sectionId: string | null;
    parentId: string | null;
    title: string;
    description: string;
    priority: string;
    childOrder: number;
    dueDate: Date | null;
    dueDatetime: Date | null;
    dueTimezone: string | null;
    dueString: string | null;
    deadline: Date | null;
    recurrenceBasis: keyof typeof RecurrenceBasis | null;
    isRecurring: boolean;
    recurrenceRule: string | null;
    completed: boolean;
    completedAt: Date | null;
    isDeleted: boolean;
    createdAt: Date;
    updatedAt: Date;
  },
  labelIds: string[] = [],
): Task {
  const result: Task = {
    id: p.id,
    user_id: p.userId,
    project_id: p.projectId,
    title: p.title,
    description: p.description,
    priority: parsePriority(p.priority),
    child_order: p.childOrder,
    is_recurring: p.isRecurring,
    label_ids: labelIds,
    completed: p.completed,
    is_deleted: p.isDeleted,
    created_at: p.createdAt.toISOString(),
    updated_at: p.updatedAt.toISOString(),
  };

  applyTaskStrings(result, p);
  applyTaskDates(result, p);
  if (p.deadline !== null)
    result.deadline = p.deadline.toISOString().slice(0, 10);
  if (p.recurrenceBasis !== null)
    result.recurrence_basis = RecurrenceBasis[p.recurrenceBasis];
  return result;
}

export function toProtocolProject(p: {
  id: string;
  userId: string;
  name: string;
  color: string;
  parentId: string | null;
  childOrder: number;
  isInbox: boolean;
  isFavorite: boolean;
  isArchived: boolean;
  isDeleted: boolean;
  createdAt: Date;
  updatedAt: Date;
}): Project {
  const result: Project = {
    id: p.id,
    user_id: p.userId,
    name: p.name,
    color: p.color,
    child_order: p.childOrder,
    is_inbox: p.isInbox,
    is_favorite: p.isFavorite,
    is_archived: p.isArchived,
    is_deleted: p.isDeleted,
    created_at: p.createdAt.toISOString(),
    updated_at: p.updatedAt.toISOString(),
  };

  if (p.parentId !== null && p.parentId !== "") {
    result.parent_id = p.parentId;
  }

  return result;
}

export function toProtocolSection(p: {
  id: string;
  projectId: string;
  userId: string;
  name: string;
  sectionOrder: number;
  isArchived: boolean;
  isDeleted: boolean;
  createdAt: Date;
  updatedAt: Date;
}): Section {
  return {
    id: p.id,
    project_id: p.projectId,
    user_id: p.userId,
    name: p.name,
    section_order: p.sectionOrder,
    is_archived: p.isArchived,
    is_deleted: p.isDeleted,
    created_at: p.createdAt.toISOString(),
    updated_at: p.updatedAt.toISOString(),
  };
}

export function toProtocolLabel(p: {
  id: string;
  userId: string;
  name: string;
  color: string;
  itemOrder: number;
  isFavorite: boolean;
  isDeleted: boolean;
}): Label {
  return {
    id: p.id,
    user_id: p.userId,
    name: p.name,
    color: p.color,
    item_order: p.itemOrder,
    is_favorite: p.isFavorite,
    is_deleted: p.isDeleted,
  };
}

export function toProtocolReminder(p: {
  id: string;
  taskId: string;
  reminderType: string;
  minuteOffset: number | null;
  dueDatetime: Date | null;
  isNotified: boolean;
  isDeleted: boolean;
  updatedAt: Date;
}): Reminder {
  const result: Reminder = {
    id: p.id,
    task_id: p.taskId,
    reminder_type: p.reminderType,
    is_notified: p.isNotified,
    is_deleted: p.isDeleted,
    updated_at: p.updatedAt.toISOString(),
  };
  if (p.minuteOffset !== null) {
    result.minute_offset = p.minuteOffset;
  }
  if (p.dueDatetime !== null) {
    result.due_datetime = p.dueDatetime.toISOString();
  }
  return result;
}

export function toProtocolFilter(p: {
  id: string;
  userId: string;
  name: string;
  query: string;
  color: string;
  itemOrder: number;
  isFavorite: boolean;
  isDeleted: boolean;
}): Filter {
  return {
    id: p.id,
    user_id: p.userId,
    name: p.name,
    query: p.query,
    color: p.color,
    item_order: p.itemOrder,
    is_favorite: p.isFavorite,
    is_deleted: p.isDeleted,
  };
}

const VoiceNoteStatusSchema = z.enum([
  VoiceNoteStatus.Pending,
  VoiceNoteStatus.Processing,
  VoiceNoteStatus.Ready,
  VoiceNoteStatus.Failed,
]);

const PriorityEnumSchema = z.enum([
  Priority.P1,
  Priority.P2,
  Priority.P3,
  Priority.P4,
]);

export const VoiceNoteSuggestedTaskSchema = z.object({
  id: z.string().min(1),
  title: z.string(),
  description: z.string(),
  suggested_project_name: z.string().optional(),
  suggested_due_date: z.string().optional(),
  suggested_priority: PriorityEnumSchema.optional(),
  created_task_id: z.string().optional(),
  dismissed: z.boolean(),
});

const VoiceNoteSuggestedTaskArraySchema = z.array(VoiceNoteSuggestedTaskSchema);

export function parseVoiceNoteSuggestedTasks(
  raw: unknown,
): VoiceNoteSuggestedTask[] {
  const parsed = VoiceNoteSuggestedTaskArraySchema.parse(raw);
  return parsed.map((item) => {
    const out: VoiceNoteSuggestedTask = {
      id: item.id,
      title: item.title,
      description: item.description,
      dismissed: item.dismissed,
    };
    if (
      item.suggested_project_name !== undefined &&
      item.suggested_project_name !== ""
    ) {
      out.suggested_project_name = item.suggested_project_name;
    }
    if (
      item.suggested_due_date !== undefined &&
      item.suggested_due_date !== ""
    ) {
      out.suggested_due_date = item.suggested_due_date;
    }
    if (item.suggested_priority !== undefined) {
      out.suggested_priority = item.suggested_priority;
    }
    if (item.created_task_id !== undefined && item.created_task_id !== "") {
      out.created_task_id = item.created_task_id;
    }
    return out;
  });
}

export function toProtocolVoiceNote(p: {
  id: string;
  userId: string;
  title: string;
  summary: string;
  transcript: string;
  rawTranscript: string;
  status: string;
  errorMessage: string | null;
  durationSeconds: number;
  audioMimeType: string;
  audioByteSize: number;
  sourceDevice: string;
  tags: string[];
  suggestedTasks: unknown;
  recordedAt: Date;
  processedAt: Date | null;
  isArchived: boolean;
  isDeleted: boolean;
  createdAt: Date;
  updatedAt: Date;
}): VoiceNote {
  const result: VoiceNote = {
    id: p.id,
    user_id: p.userId,
    title: p.title,
    summary: p.summary,
    transcript: p.transcript,
    raw_transcript: p.rawTranscript,
    status: VoiceNoteStatusSchema.parse(p.status),
    duration_seconds: p.durationSeconds,
    audio_mime_type: p.audioMimeType,
    audio_byte_size: p.audioByteSize,
    source_device: p.sourceDevice,
    tags: [...p.tags],
    suggested_tasks: parseVoiceNoteSuggestedTasks(p.suggestedTasks),
    recorded_at: p.recordedAt.toISOString(),
    is_archived: p.isArchived,
    is_deleted: p.isDeleted,
    created_at: p.createdAt.toISOString(),
    updated_at: p.updatedAt.toISOString(),
  };
  if (p.errorMessage !== null && p.errorMessage !== "") {
    result.error_message = p.errorMessage;
  }
  if (p.processedAt !== null) {
    result.processed_at = p.processedAt.toISOString();
  }
  return result;
}

export function findSuggestedTargetProjectId(
  projects: readonly Project[],
  suggestedProjectName: string | undefined,
): string | undefined {
  const normalizedTarget = suggestedProjectName?.trim().toLowerCase();
  if (normalizedTarget !== undefined && normalizedTarget !== "") {
    const matched = projects.find(
      (p) => p.name.trim().toLowerCase() === normalizedTarget,
    );
    if (matched !== undefined) {
      return matched.id;
    }
  }
  return projects.find((p) => p.is_inbox)?.id;
}
