import type {
  SyncCommand,
  TaskAddArgs,
  TaskUpdateArgs,
} from "@shepherdjerred/facet-protocol";
import type { OutboxEntry } from "./workspace-storage.ts";
import {
  commandReferencedIds,
  entryAttachmentCommentId,
  producedTempId,
} from "./workspace-sync.ts";

function isPureScalarTaskUpdate(args: TaskUpdateArgs): boolean {
  return (
    args.append_comment === undefined &&
    args.remove_comment_id === undefined &&
    args.remove_attachment_id === undefined &&
    args.restore_deleted === undefined
  );
}

function clearOrSet(
  value: string | undefined,
  current: string | undefined,
): string | undefined {
  if (value === undefined) return current;
  return value === "" ? undefined : value;
}

function mergeClearableFields(
  addArgs: TaskAddArgs,
  updateArgs: TaskUpdateArgs,
): Partial<TaskAddArgs> {
  const sectionId = clearOrSet(updateArgs.section_id, addArgs.section_id);
  const parentId = clearOrSet(updateArgs.parent_id, addArgs.parent_id);
  const dueDate = clearOrSet(updateArgs.due_date, addArgs.due_date);
  const dueDatetime = clearOrSet(updateArgs.due_datetime, addArgs.due_datetime);
  const dueTimezone = clearOrSet(updateArgs.due_timezone, addArgs.due_timezone);
  const dueString = clearOrSet(updateArgs.due_string, addArgs.due_string);
  const deadline = clearOrSet(updateArgs.deadline, addArgs.deadline);
  const recurrenceRule = clearOrSet(
    updateArgs.recurrence_rule,
    addArgs.recurrence_rule,
  );
  return {
    ...(sectionId === undefined ? {} : { section_id: sectionId }),
    ...(parentId === undefined ? {} : { parent_id: parentId }),
    ...(dueDate === undefined ? {} : { due_date: dueDate }),
    ...(dueDatetime === undefined ? {} : { due_datetime: dueDatetime }),
    ...(dueTimezone === undefined ? {} : { due_timezone: dueTimezone }),
    ...(dueString === undefined ? {} : { due_string: dueString }),
    ...(deadline === undefined ? {} : { deadline }),
    ...(recurrenceRule === undefined
      ? {}
      : { recurrence_rule: recurrenceRule }),
  };
}

function mergeUpdateIntoAdd(
  addArgs: TaskAddArgs,
  updateArgs: TaskUpdateArgs,
): TaskAddArgs {
  const description = updateArgs.description ?? addArgs.description;
  const priority = updateArgs.priority ?? addArgs.priority;
  const childOrder = updateArgs.child_order ?? addArgs.child_order;
  const labelIds =
    updateArgs.label_ids === undefined
      ? addArgs.label_ids
      : [...updateArgs.label_ids];
  const recurrenceBasis =
    updateArgs.recurrence_basis ?? addArgs.recurrence_basis;

  return {
    title: updateArgs.title ?? addArgs.title,
    project_id:
      updateArgs.project_id === undefined || updateArgs.project_id === ""
        ? addArgs.project_id
        : updateArgs.project_id,
    ...mergeClearableFields(addArgs, updateArgs),
    ...(description === undefined ? {} : { description }),
    ...(priority === undefined ? {} : { priority }),
    ...(childOrder === undefined ? {} : { child_order: childOrder }),
    ...(labelIds === undefined ? {} : { label_ids: labelIds }),
    ...(recurrenceBasis === undefined
      ? {}
      : { recurrence_basis: recurrenceBasis }),
  };
}

function mergeTaskUpdates(
  earlier: TaskUpdateArgs,
  later: TaskUpdateArgs,
): TaskUpdateArgs {
  const next: TaskUpdateArgs = { ...earlier, ...later };
  if (later.project_id === "" && earlier.project_id !== undefined) {
    next.project_id = earlier.project_id;
  }
  return next;
}

function targetedTaskId(entry: OutboxEntry): string | undefined {
  const { command } = entry.queued;
  if (command.type === "TaskAdd") {
    return entry.queued.temp_id ?? entry.queued.uuid;
  }
  if (
    command.type === "TaskUpdate" ||
    command.type === "TaskComplete" ||
    command.type === "TaskUncomplete" ||
    command.type === "TaskDelete" ||
    command.type === "TaskReorder"
  ) {
    return command.args.id;
  }
  return undefined;
}

function externalReferencesOf(
  entry: OutboxEntry,
  dead: ReadonlySet<string>,
): string[] {
  const { command } = entry.queued;
  if (command.type === "TaskReschedule") return [];
  if (command.type === "TaskMove") {
    const parents: string[] = [];
    for (const item of command.args.tasks) {
      if (!dead.has(item.id) && item.parent_id !== undefined) {
        parents.push(item.parent_id);
      }
    }
    return parents;
  }
  return commandReferencedIds(command);
}

function reviveReferencedDeadTasks(
  entry: OutboxEntry,
  dead: Set<string>,
): boolean {
  const target = targetedTaskId(entry);
  if (target !== undefined && dead.has(target)) return false;

  let changed = false;
  for (const ref of externalReferencesOf(entry, dead)) {
    if (dead.delete(ref)) changed = true;
  }
  return changed;
}

function applyTaskLifecycle(
  entry: OutboxEntry,
  localTaskStatus: Map<string, "alive" | "deleted">,
): void {
  const { command } = entry.queued;
  if (command.type === "TaskAdd") {
    localTaskStatus.set(entry.queued.temp_id ?? entry.queued.uuid, "alive");
  } else if (
    command.type === "TaskDelete" &&
    localTaskStatus.has(command.args.id)
  ) {
    localTaskStatus.set(command.args.id, "deleted");
  } else if (
    command.type === "TaskUpdate" &&
    command.args.restore_deleted === true &&
    localTaskStatus.has(command.args.id)
  ) {
    localTaskStatus.set(command.args.id, "alive");
  }
}

function findDeadLocalTasks(outbox: readonly OutboxEntry[]): Set<string> {
  const localTaskStatus = new Map<string, "alive" | "deleted">();
  for (const entry of outbox) applyTaskLifecycle(entry, localTaskStatus);

  const dead = new Set<string>();
  for (const [id, status] of localTaskStatus) {
    if (status === "deleted") dead.add(id);
  }
  let changed = dead.size > 0;
  while (changed) {
    changed = false;
    for (const entry of outbox) {
      if (reviveReferencedDeadTasks(entry, dead)) changed = true;
    }
  }
  return dead;
}

function replaceBatchTasks<T extends { id: string }>(
  entry: OutboxEntry,
  items: readonly T[],
  dead: ReadonlySet<string>,
  build: (tasks: T[]) => SyncCommand,
): OutboxEntry | null {
  const tasks = items.filter((item) => !dead.has(item.id));
  if (tasks.length === 0) return null;
  if (tasks.length === items.length) return entry;
  return { ...entry, queued: { ...entry.queued, command: build(tasks) } };
}

function filterBatchCommand(
  entry: OutboxEntry,
  dead: ReadonlySet<string>,
): OutboxEntry | null {
  const { command } = entry.queued;
  if (command.type === "TaskMove") {
    return replaceBatchTasks(entry, command.args.tasks, dead, (tasks) => ({
      type: "TaskMove",
      args: { tasks },
    }));
  }
  if (command.type === "TaskReschedule") {
    return replaceBatchTasks(entry, command.args.tasks, dead, (tasks) => ({
      type: "TaskReschedule",
      args: { tasks },
    }));
  }
  return entry;
}

function filterDeadLocalEntries(
  outbox: readonly OutboxEntry[],
  dead: ReadonlySet<string>,
): { surviving: OutboxEntry[]; droppedAttachmentCommentIds: string[] } {
  const surviving: OutboxEntry[] = [];
  const droppedAttachmentCommentIds: string[] = [];
  for (const entry of outbox) {
    const target = targetedTaskId(entry);
    if (target !== undefined && dead.has(target)) {
      const attachmentId = entryAttachmentCommentId(entry);
      if (attachmentId !== undefined) {
        droppedAttachmentCommentIds.push(attachmentId);
      }
      continue;
    }
    const filtered = filterBatchCommand(entry, dead);
    if (filtered !== null) surviving.push(filtered);
  }
  return { surviving, droppedAttachmentCommentIds };
}

function hasForwardTempRef(
  args: TaskUpdateArgs,
  allCreatedTempIds: ReadonlySet<string>,
  definedBeforeAdd: ReadonlySet<string>,
): boolean {
  const candidates = [
    args.project_id,
    args.section_id,
    args.parent_id,
    ...(args.label_ids ?? []),
  ];
  for (const ref of candidates) {
    if (
      ref !== undefined &&
      ref !== "" &&
      allCreatedTempIds.has(ref) &&
      !definedBeforeAdd.has(ref)
    ) {
      return true;
    }
  }
  return false;
}

type AddSlot = {
  index: number;
  definedBeforeAdd: Set<string>;
  sealed: boolean;
};

type FoldContext = {
  allCreatedTempIds: ReadonlySet<string>;
  addByTempId: Map<string, AddSlot>;
  result: OutboxEntry[];
};

function tryFoldTaskUpdate(
  command: Extract<SyncCommand, { type: "TaskUpdate" }>,
  ctx: FoldContext,
): boolean {
  const targetAdd = ctx.addByTempId.get(command.args.id);
  if (!isPureScalarTaskUpdate(command.args)) {
    if (targetAdd !== undefined && command.args.restore_deleted !== undefined) {
      targetAdd.sealed = true;
    }
    return false;
  }

  if (
    targetAdd !== undefined &&
    !targetAdd.sealed &&
    !hasForwardTempRef(
      command.args,
      ctx.allCreatedTempIds,
      targetAdd.definedBeforeAdd,
    )
  ) {
    const addEntry = ctx.result[targetAdd.index];
    if (addEntry?.queued.command.type === "TaskAdd") {
      addEntry.queued = {
        ...addEntry.queued,
        command: {
          type: "TaskAdd",
          args: mergeUpdateIntoAdd(addEntry.queued.command.args, command.args),
        },
      };
      return true;
    }
  }

  const previous = ctx.result.at(-1);
  if (
    previous?.queued.command.type === "TaskUpdate" &&
    previous.queued.command.args.id === command.args.id &&
    isPureScalarTaskUpdate(previous.queued.command.args)
  ) {
    previous.queued = {
      ...previous.queued,
      command: {
        type: "TaskUpdate",
        args: mergeTaskUpdates(previous.queued.command.args, command.args),
      },
    };
    return true;
  }

  if (targetAdd !== undefined) targetAdd.sealed = true;
  return false;
}

function tryFoldTaskReorder(
  command: Extract<SyncCommand, { type: "TaskReorder" }>,
  ctx: FoldContext,
): boolean {
  const targetAdd = ctx.addByTempId.get(command.args.id);
  if (targetAdd === undefined || targetAdd.sealed) return false;
  const addEntry = ctx.result[targetAdd.index];
  if (addEntry?.queued.command.type !== "TaskAdd") return false;
  addEntry.queued = {
    ...addEntry.queued,
    command: {
      type: "TaskAdd",
      args: {
        ...addEntry.queued.command.args,
        child_order: command.args.child_order,
      },
    },
  };
  return true;
}

function sealReferencedAdds(
  command: SyncCommand,
  addByTempId: Map<string, AddSlot>,
): void {
  if (
    command.type === "TaskComplete" ||
    command.type === "TaskUncomplete" ||
    command.type === "TaskDelete"
  ) {
    const slot = addByTempId.get(command.args.id);
    if (slot !== undefined) slot.sealed = true;
    return;
  }
  if (command.type === "TaskMove" || command.type === "TaskReschedule") {
    for (const item of command.args.tasks) {
      const slot = addByTempId.get(item.id);
      if (slot !== undefined) slot.sealed = true;
    }
  }
}

function processCompactionEntry(
  entry: OutboxEntry,
  definedSoFar: Set<string>,
  ctx: FoldContext,
): void {
  const { command } = entry.queued;
  if (command.type === "TaskAdd") {
    const tempId = entry.queued.temp_id ?? entry.queued.uuid;
    ctx.addByTempId.set(tempId, {
      index: ctx.result.length,
      definedBeforeAdd: new Set(definedSoFar),
      sealed: false,
    });
    definedSoFar.add(tempId);
    ctx.result.push(structuredClone(entry));
    return;
  }

  const addedTempId = producedTempId(entry);
  if (addedTempId !== undefined) {
    definedSoFar.add(addedTempId);
    ctx.result.push(structuredClone(entry));
    return;
  }

  if (command.type === "TaskUpdate" && tryFoldTaskUpdate(command, ctx)) return;
  if (command.type === "TaskReorder" && tryFoldTaskReorder(command, ctx)) {
    return;
  }

  sealReferencedAdds(command, ctx.addByTempId);
  ctx.result.push(structuredClone(entry));
}

export function compactLocalOutbox(outbox: readonly OutboxEntry[]): {
  entries: OutboxEntry[];
  droppedAttachmentCommentIds: string[];
} {
  if (outbox.length === 0) {
    return { entries: [], droppedAttachmentCommentIds: [] };
  }
  const dead = findDeadLocalTasks(outbox);
  const { surviving, droppedAttachmentCommentIds } =
    dead.size > 0
      ? filterDeadLocalEntries(outbox, dead)
      : { surviving: [...outbox], droppedAttachmentCommentIds: [] };

  const allCreatedTempIds = new Set<string>();
  for (const entry of surviving) {
    const tempId = producedTempId(entry);
    if (tempId !== undefined) allCreatedTempIds.add(tempId);
  }

  const definedSoFar = new Set<string>();
  const ctx: FoldContext = {
    allCreatedTempIds,
    addByTempId: new Map(),
    result: [],
  };

  for (const entry of surviving) {
    processCompactionEntry(entry, definedSoFar, ctx);
  }

  return { entries: ctx.result, droppedAttachmentCommentIds };
}
