import type { Task } from "../../protocol/generated.ts";
import { inferTaskUpdateAction, MetricCommitStack } from "../audit-diff.ts";
import type { ActorKind } from "../auth-types.ts";
import { applyCommentMutation } from "../comments.ts";
import { buildTaskCompletionUpdate } from "../recurrence.ts";
import {
  applyTaskUpdateDates,
  applyTaskUpdateFields,
  assertOwnedEntry,
  MonotonicClock,
  newMemoryTask,
  queryStoredEntries,
  restoreMap,
  type StoredUser,
} from "./in-memory-helpers.ts";
import {
  getOwnedInMemoryItem,
  type InMemoryEntityMaps,
  type InMemorySecondaryCtx,
} from "./in-memory-secondary.ts";
import {
  recordInMemoryMutation,
  type StoredApiToken,
} from "./in-memory-tokens-audit.ts";
import { recordTaskMutationMetric } from "../mappers.ts";
import {
  type CreateTaskInput,
  EntityNotFoundError,
  type ListTasksFilter,
  type UpdateTaskInput,
  type VoiceNoteAudio,
} from "../types.ts";

export type StoredProcessedCommand = {
  uuid: string;
  userId: string;
  status: string;
  resultId: string | null;
  tokenId: string | null;
  actorName: string | null;
  actorKind: ActorKind | null;
};

export type InMemoryBackingState = InMemoryEntityMaps & {
  attachments: Map<string, Map<string, Uint8Array<ArrayBuffer>>>;
  voiceNoteAudio: Map<string, VoiceNoteAudio>;
  clock: MonotonicClock;
  metrics: MetricCommitStack;
  users: Map<string, StoredUser>;
  processedCommands: Map<string, StoredProcessedCommand>;
  apiTokens: Map<string, StoredApiToken>;
};

export function createEmptyBackingState(): InMemoryBackingState {
  return {
    attachments: new Map(),
    voiceNoteAudio: new Map(),
    clock: new MonotonicClock(),
    metrics: new MetricCommitStack(),
    users: new Map(),
    tasks: new Map(),
    projects: new Map(),
    sections: new Map(),
    labels: new Map(),
    filters: new Map(),
    voiceNotes: new Map(),
    processedCommands: new Map(),
    apiTokens: new Map(),
    mutationEvents: new Map(),
  };
}

export async function runWithInMemorySavepoint<T>(
  state: InMemoryBackingState,
  fn: () => Promise<T>,
): Promise<T> {
  const clockSnap = state.clock.snapshot();
  const usersSnap = structuredClone(state.users);
  const attachmentSnap = structuredClone(state.attachments);
  const voiceNoteAudioSnap = structuredClone(state.voiceNoteAudio);
  const tasksSnap = structuredClone(state.tasks);
  const projectsSnap = structuredClone(state.projects);
  const sectionsSnap = structuredClone(state.sections);
  const labelsSnap = structuredClone(state.labels);
  const filtersSnap = structuredClone(state.filters);
  const voiceNotesSnap = structuredClone(state.voiceNotes);
  const commandsSnap = structuredClone(state.processedCommands);
  const tokensSnap = structuredClone(state.apiTokens);
  const eventsSnap = structuredClone(state.mutationEvents);
  state.metrics.pushScope();
  try {
    const result = await fn();
    state.metrics.commitScope();
    return result;
  } catch (error: unknown) {
    state.metrics.rollbackScope();
    state.clock.restore(clockSnap);
    restoreMap(state.users, usersSnap);
    restoreMap(state.tasks, tasksSnap);
    restoreMap(state.attachments, attachmentSnap);
    restoreMap(state.voiceNoteAudio, voiceNoteAudioSnap);
    restoreMap(state.projects, projectsSnap);
    restoreMap(state.sections, sectionsSnap);
    restoreMap(state.labels, labelsSnap);
    restoreMap(state.filters, filtersSnap);
    restoreMap(state.voiceNotes, voiceNotesSnap);
    restoreMap(state.processedCommands, commandsSnap);
    restoreMap(state.apiTokens, tokensSnap);
    restoreMap(state.mutationEvents, eventsSnap);
    throw error;
  }
}

function validateInMemoryLabelIds(
  ctx: InMemorySecondaryCtx,
  userId: string,
  labelIds: string[],
): string[] {
  const deduped = [...new Set(labelIds)];
  for (const labelId of deduped) {
    const label = ctx.labels.get(labelId);
    if (label?.userId !== userId || label.value.is_deleted) {
      throw new EntityNotFoundError("Label", labelId);
    }
  }
  return deduped;
}

const PARENT_PROJECT_INVARIANT_ERROR =
  "The moved task and its parent must share a project and cannot form a cycle.";

function validateInMemoryParentChain(
  ctx: InMemorySecondaryCtx,
  userId: string,
  options: {
    taskId: string | undefined;
    effectiveProjectId: string | undefined;
    effectiveParentId: string;
  },
): void {
  const seen = new Set<string>(
    options.taskId === undefined ? [] : [options.taskId],
  );
  let cursor: string | undefined = options.effectiveParentId;
  while (cursor !== undefined && cursor !== "") {
    if (seen.has(cursor)) {
      throw new TypeError(PARENT_PROJECT_INVARIANT_ERROR);
    }
    seen.add(cursor);
    const parent = ctx.tasks.get(cursor);
    const projectMismatch =
      options.effectiveProjectId !== undefined &&
      parent?.value.project_id !== options.effectiveProjectId;
    if (
      projectMismatch ||
      parent?.userId !== userId ||
      parent.value.is_deleted
    ) {
      throw new TypeError(PARENT_PROJECT_INVARIANT_ERROR);
    }
    cursor = parent.value.parent_id;
  }
}

function validateInMemoryNoCrossProjectChildren(
  ctx: InMemorySecondaryCtx,
  userId: string,
  taskId: string,
  newProjectId: string,
): void {
  for (const entry of ctx.tasks.values()) {
    const isCrossProjectChild =
      entry.userId === userId &&
      !entry.value.is_deleted &&
      entry.value.parent_id === taskId &&
      entry.value.project_id !== newProjectId;
    if (isCrossProjectChild) {
      throw new TypeError(PARENT_PROJECT_INVARIANT_ERROR);
    }
  }
}

function validateInMemoryTaskHierarchy(
  ctx: InMemorySecondaryCtx,
  userId: string,
  refs: {
    taskId?: string | undefined;
    projectId: string | undefined;
    parentId?: string | null | undefined;
    currentProjectId?: string | undefined;
    currentParentId?: string | undefined;
  },
): void {
  const effectiveProjectId = refs.projectId ?? refs.currentProjectId;
  const effectiveParentId =
    refs.parentId === undefined ? refs.currentParentId : refs.parentId;

  if (
    effectiveParentId !== undefined &&
    effectiveParentId !== null &&
    effectiveParentId !== ""
  ) {
    validateInMemoryParentChain(ctx, userId, {
      taskId: refs.taskId,
      effectiveProjectId,
      effectiveParentId,
    });
  }

  if (
    refs.taskId !== undefined &&
    refs.projectId !== undefined &&
    refs.projectId !== refs.currentProjectId
  ) {
    validateInMemoryNoCrossProjectChildren(
      ctx,
      userId,
      refs.taskId,
      refs.projectId,
    );
  }
}

function validateInMemoryTaskRefs(
  ctx: InMemorySecondaryCtx,
  userId: string,
  refs: {
    taskId?: string | undefined;
    projectId: string | undefined;
    sectionId: string | null | undefined;
    parentId?: string | null | undefined;
    currentProjectId?: string | undefined;
    currentSectionId?: string | undefined;
    currentParentId?: string | undefined;
    skipHierarchyCheck?: boolean | undefined;
  },
): void {
  if (
    refs.projectId === undefined &&
    refs.sectionId === undefined &&
    refs.parentId === undefined
  ) {
    return;
  }
  if (refs.projectId !== undefined) {
    assertOwnedEntry(ctx.projects, refs.projectId, userId, "Project");
  }
  const effectiveProjectId = refs.projectId ?? refs.currentProjectId;
  const effectiveSectionId =
    refs.sectionId === undefined ? refs.currentSectionId : refs.sectionId;
  if (
    effectiveSectionId !== undefined &&
    effectiveSectionId !== null &&
    effectiveSectionId !== ""
  ) {
    const sec = assertOwnedEntry(
      ctx.sections,
      effectiveSectionId,
      userId,
      "Section",
    );
    if (
      effectiveProjectId !== undefined &&
      sec.value.project_id !== effectiveProjectId
    ) {
      throw new TypeError(
        "The destination section must belong to the destination project.",
      );
    }
  }
  if (
    refs.skipHierarchyCheck !== true &&
    (refs.projectId !== undefined || refs.parentId !== undefined)
  ) {
    validateInMemoryTaskHierarchy(ctx, userId, refs);
  }
}

export function createInMemoryTask(
  ctx: InMemorySecondaryCtx,
  data: CreateTaskInput,
): Task {
  validateInMemoryTaskRefs(ctx, data.userId, {
    projectId: data.projectId,
    sectionId: data.sectionId,
    parentId: data.parentId,
  });
  const labelIds =
    data.labelIds === undefined
      ? []
      : validateInMemoryLabelIds(ctx, data.userId, data.labelIds);
  const id = data.id ?? crypto.randomUUID();
  const now = ctx.clock.now();
  const task = newMemoryTask(data, id, now.toISOString(), labelIds);
  const syncSeq = ctx.nextSyncSeq(data.userId);
  ctx.tasks.set(id, {
    value: task,
    userId: data.userId,
    updatedAt: now,
    syncSeq,
  });
  ctx.onCommit(() => {
    recordTaskMutationMetric("created");
  });
  const cloned = structuredClone(task);
  recordInMemoryMutation(ctx.mutationEvents, ctx.clock, {
    userId: data.userId,
    syncSeq,
    entityType: "task",
    entityId: id,
    action: ctx.audit?.actionHint ?? "create",
    audit: ctx.audit,
    before: null,
    after: cloned,
    onCommit: ctx.onCommit,
  });
  return cloned;
}

export function updateInMemoryTask(
  ctx: InMemorySecondaryCtx,
  attachments: Map<string, Map<string, Uint8Array<ArrayBuffer>>>,
  id: string,
  options: { userId: string; data: UpdateTaskInput },
): Task | null {
  const entry = ctx.tasks.get(id);
  if (entry?.userId !== options.userId) {
    return null;
  }
  validateInMemoryTaskRefs(ctx, options.userId, {
    taskId: id,
    projectId: options.data.projectId,
    sectionId: options.data.sectionId,
    parentId: options.data.parentId,
    currentProjectId: entry.value.project_id,
    currentSectionId: entry.value.section_id,
    currentParentId: entry.value.parent_id,
    skipHierarchyCheck: options.data.skipHierarchyCheck,
  });
  const validated: UpdateTaskInput =
    options.data.labelIds === undefined
      ? options.data
      : {
          ...options.data,
          labelIds: validateInMemoryLabelIds(
            ctx,
            options.userId,
            options.data.labelIds,
          ),
        };
  const updated = ctx.mutateWithAudit({
    map: ctx.tasks,
    id,
    userId: options.userId,
    entityType: "task",
    resolveAction: (before, after) =>
      inferTaskUpdateAction(before, after, validated, ctx.audit?.actionHint),
    mutate: (task, nowIso) => {
      applyCommentMutation(task, validated, attachments);
      applyTaskUpdateFields(task, validated);
      applyTaskUpdateDates(task, validated);
      task.updated_at = nowIso;
    },
  });
  if (updated !== null) {
    ctx.onCommit(() => {
      recordTaskMutationMetric(
        validated.isDeleted === true ? "deleted" : "updated",
      );
    });
  }
  return updated;
}

export function completeInMemoryTask(
  ctx: InMemorySecondaryCtx,
  attachments: Map<string, Map<string, Uint8Array<ArrayBuffer>>>,
  id: string,
  options: { userId: string; completedAt: Date },
): Task | null {
  const entry = ctx.tasks.get(id);
  if (entry?.userId !== options.userId || entry.value.is_deleted) {
    return null;
  }
  const update = buildTaskCompletionUpdate(entry.value, options.completedAt);
  const effectiveCtx: InMemorySecondaryCtx =
    ctx.audit === undefined || ctx.audit.actionHint !== undefined
      ? ctx
      : { ...ctx, audit: { ...ctx.audit, actionHint: "complete" } };
  return updateInMemoryTask(effectiveCtx, attachments, id, {
    userId: options.userId,
    data: update,
  });
}

export function getInMemoryTask(
  ctx: InMemorySecondaryCtx,
  id: string,
  userId?: string,
): Task | null {
  return getOwnedInMemoryItem(ctx.tasks, id, userId);
}

export function listInMemoryTasks(
  ctx: InMemorySecondaryCtx,
  filter: ListTasksFilter,
): Task[] {
  const pid =
    filter.projectId === undefined || filter.projectId === ""
      ? undefined
      : filter.projectId;
  return queryStoredEntries(ctx.tasks, filter, {
    predicate: pid === undefined ? undefined : (t) => t.project_id === pid,
    compare: (a, b) => a.child_order - b.child_order,
  });
}
