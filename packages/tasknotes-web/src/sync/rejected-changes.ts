import type { SyncCommand } from "@shepherdjerred/facet-protocol";
import {
  projectWorkspace,
  type OutboxEntry,
  type RejectedChange,
  type WorkspaceRecord,
} from "./workspace-storage.ts";
import {
  commandReferencedIds,
  entryAttachmentCommentId,
  producedTempId,
} from "./outbox-helpers.ts";
import { remapQueued } from "./workspace-sync.ts";

const STATIC_ACTION_LABELS: Record<SyncCommand["type"], string> = {
  TaskAdd: "Add task",
  TaskUpdate: "Update task",
  TaskDelete: "Delete task",
  TaskComplete: "Complete task",
  TaskUncomplete: "Reopen task",
  TaskReorder: "Reorder task",
  TaskMove: "Move tasks",
  TaskReschedule: "Reschedule tasks",
  ProjectAdd: "Add project",
  ProjectUpdate: "Update project",
  ProjectDelete: "Delete project",
  SectionAdd: "Add section",
  SectionUpdate: "Update section",
  SectionDelete: "Delete section",
  LabelAdd: "Add label",
  LabelUpdate: "Update label",
  LabelDelete: "Delete label",
  FilterAdd: "Add filter",
  FilterUpdate: "Update filter",
  FilterDelete: "Delete filter",
  VoiceNoteUpdate: "Update voice note",
  VoiceNoteDelete: "Delete voice note",
};

export function commandActionLabel(command: SyncCommand): string {
  if (command.type === "TaskUpdate") {
    const args = command.args;
    if (args.restore_deleted === true) return "Restore task";
    if (args.append_comment !== undefined) return "Add comment";
    if (args.remove_comment_id !== undefined) return "Delete comment";
    if (args.remove_attachment_id !== undefined) return "Remove attachment";
  }
  if (command.type === "TaskMove" && command.args.tasks.length === 1) {
    return "Move task";
  }
  if (command.type === "TaskReschedule" && command.args.tasks.length === 1) {
    return "Reschedule task";
  }
  return STATIC_ACTION_LABELS[command.type];
}

export function cleanRejectionError(raw: string): string {
  const firstLine = raw
    .split(/\r?\n/u)
    .map((line) => line.trim())
    .find((line) => line.length > 0 && !line.startsWith("at "));
  if (firstLine === undefined) return "The server rejected this change.";
  const stackIndex = firstLine.search(/\s+at\s+\S+\s*\(/u);
  let cleaned = (
    stackIndex === -1 ? firstLine : firstLine.slice(0, stackIndex)
  ).trim();
  for (let pass = 0; pass < 3; pass += 1) {
    const next = cleaned
      .replace(
        /^(?:(?:sync_)?error|internal_error|prisma[a-z]*error|bad_request|validation_error)\s*:\s*/iu,
        "",
      )
      .replace(/^\[[A-Z0-9_-]+\]\s*/u, "")
      .trim();
    if (next === cleaned) break;
    cleaned = next;
  }
  if (cleaned === "" || /^at\s+\S+/u.test(cleaned)) {
    return "The server rejected this change.";
  }
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

type TitleLookup = {
  tasks: Map<string, string>;
  projects: Map<string, string>;
  sections: Map<string, string>;
  labels: Map<string, string>;
  filters: Map<string, string>;
};

function addOutboxTitle(entry: OutboxEntry, lookup: TitleLookup): void {
  const tempId = producedTempId(entry);
  if (tempId === undefined) return;
  const { command } = entry.queued;
  if (command.type === "TaskAdd" && !lookup.tasks.has(tempId)) {
    lookup.tasks.set(tempId, command.args.title);
  } else if (command.type === "ProjectAdd" && !lookup.projects.has(tempId)) {
    lookup.projects.set(tempId, command.args.name);
  } else if (command.type === "SectionAdd" && !lookup.sections.has(tempId)) {
    lookup.sections.set(tempId, command.args.name);
  } else if (command.type === "LabelAdd" && !lookup.labels.has(tempId)) {
    lookup.labels.set(tempId, command.args.name);
  } else if (command.type === "FilterAdd" && !lookup.filters.has(tempId)) {
    lookup.filters.set(tempId, command.args.name);
  }
}

function buildTitleLookup(record: WorkspaceRecord): TitleLookup {
  const lookup: TitleLookup = {
    tasks: new Map<string, string>(),
    projects: new Map<string, string>(),
    sections: new Map<string, string>(),
    labels: new Map<string, string>(),
    filters: new Map<string, string>(),
  };

  for (const source of [record.base, record.data]) {
    for (const item of source.tasks) lookup.tasks.set(item.id, item.title);
    for (const item of source.projects) lookup.projects.set(item.id, item.name);
    for (const item of source.sections) lookup.sections.set(item.id, item.name);
    for (const item of source.labels) lookup.labels.set(item.id, item.name);
    for (const item of source.filters) lookup.filters.set(item.id, item.name);
  }
  for (const entry of record.outbox) addOutboxTitle(entry, lookup);
  return lookup;
}

function resolveBatchTitle(
  ids: readonly string[],
  tasks: ReadonlyMap<string, string>,
): string | undefined {
  if (ids.length === 0) return undefined;
  if (ids.length === 1) {
    const first = ids[0];
    return first === undefined ? undefined : tasks.get(first);
  }
  return `${ids.length.toString()} tasks`;
}

function resolveTaskTitle(
  command: Extract<SyncCommand, { type: `Task${string}` }>,
  tasks: ReadonlyMap<string, string>,
): string | undefined {
  if (command.type === "TaskAdd") return command.args.title || undefined;
  if (command.type === "TaskUpdate") {
    return command.args.title ?? tasks.get(command.args.id);
  }
  if (command.type === "TaskMove" || command.type === "TaskReschedule") {
    return resolveBatchTitle(
      command.args.tasks.map((item) => item.id),
      tasks,
    );
  }
  return tasks.get(command.args.id);
}

function resolveCollectionTitle(
  command: Exclude<SyncCommand, { type: `Task${string}` }>,
  lookup: TitleLookup,
): string | undefined {
  const mapByPrefix = {
    Project: lookup.projects,
    Section: lookup.sections,
    Label: lookup.labels,
    Filter: lookup.filters,
  } as const;
  const map = command.type.startsWith("Project")
    ? mapByPrefix.Project
    : command.type.startsWith("Section")
      ? mapByPrefix.Section
      : command.type.startsWith("Label")
        ? mapByPrefix.Label
        : mapByPrefix.Filter;
  const name: unknown = Reflect.get(command.args, "name");
  if (typeof name === "string" && name !== "") return name;
  return "id" in command.args ? map.get(command.args.id) : undefined;
}

function resolveTargetTitle(
  command: SyncCommand,
  lookup: TitleLookup,
): string | undefined {
  if (
    command.type === "TaskAdd" ||
    command.type === "TaskUpdate" ||
    command.type === "TaskDelete" ||
    command.type === "TaskComplete" ||
    command.type === "TaskUncomplete" ||
    command.type === "TaskReorder" ||
    command.type === "TaskMove" ||
    command.type === "TaskReschedule"
  ) {
    return resolveTaskTitle(command, lookup.tasks);
  }
  return resolveCollectionTitle(command, lookup);
}

function collectTransitiveDependents(
  outbox: readonly OutboxEntry[],
  seedUuids: ReadonlySet<string>,
): Set<string> {
  const affected = new Set<string>(seedUuids);
  const affectedTempIds = new Set<string>();
  for (const entry of outbox) {
    if (!affected.has(entry.queued.uuid)) continue;
    const tempId = producedTempId(entry);
    if (tempId !== undefined) affectedTempIds.add(tempId);
  }
  if (affectedTempIds.size === 0) return affected;
  for (const entry of outbox) {
    if (affected.has(entry.queued.uuid)) continue;
    const refs = commandReferencedIds(entry.queued.command);
    if (refs.some((ref) => affectedTempIds.has(ref))) {
      affected.add(entry.queued.uuid);
      const tempId = producedTempId(entry);
      if (tempId !== undefined) affectedTempIds.add(tempId);
    }
  }
  return affected;
}

function collectRejectedPrerequisites(
  outbox: readonly OutboxEntry[],
  targetUuid: string,
): Set<string> {
  const producerByTempId = new Map<string, OutboxEntry>();
  const entryByUuid = new Map<string, OutboxEntry>();
  for (const entry of outbox) {
    entryByUuid.set(entry.queued.uuid, entry);
    const tempId = producedTempId(entry);
    if (tempId !== undefined) producerByTempId.set(tempId, entry);
  }

  const prerequisites = new Set<string>();
  const stack = [targetUuid];
  while (stack.length > 0) {
    const currentUuid = stack.pop();
    if (currentUuid === undefined) break;
    const entry = entryByUuid.get(currentUuid);
    if (entry === undefined) continue;
    for (const ref of commandReferencedIds(entry.queued.command)) {
      const producer = producerByTempId.get(ref);
      if (
        producer !== undefined &&
        producer.queued.uuid !== currentUuid &&
        producer.rejection !== undefined &&
        !prerequisites.has(producer.queued.uuid)
      ) {
        prerequisites.add(producer.queued.uuid);
        stack.push(producer.queued.uuid);
      }
    }
  }
  return prerequisites;
}

function findBlockingFailedAdd(
  entry: OutboxEntry,
  failedAddByTempId: ReadonlyMap<string, OutboxEntry>,
): OutboxEntry | undefined {
  for (const ref of commandReferencedIds(entry.queued.command)) {
    const candidate = failedAddByTempId.get(ref);
    if (
      candidate !== undefined &&
      candidate.queued.uuid !== entry.queued.uuid
    ) {
      return candidate;
    }
  }
  return undefined;
}

function buildCascadeHint(
  blockedBy: OutboxEntry | undefined,
  dependentCount: number,
  lookup: TitleLookup,
): string | undefined {
  if (blockedBy !== undefined) {
    const blockerLabel = commandActionLabel(blockedBy.queued.command);
    const blockerTitle = resolveTargetTitle(blockedBy.queued.command, lookup);
    return blockerTitle === undefined
      ? `Depends on failed “${blockerLabel}”. Retrying will retry the original change first.`
      : `Depends on failed “${blockerLabel}” (“${blockerTitle}”). Retrying will retry the original change first.`;
  }
  if (dependentCount > 0) {
    const suffix =
      dependentCount === 1
        ? "1 later change depends"
        : `${dependentCount.toString()} later changes depend`;
    return `${suffix} on this item. Retrying will replay them in order; discarding will remove them too.`;
  }
  return undefined;
}

export function describeRejectedChanges(
  record: WorkspaceRecord,
): RejectedChange[] {
  const lookup = buildTitleLookup(record);
  const failedAddByTempId = new Map<string, OutboxEntry>();
  const dependentCountByUuid = new Map<string, number>();

  for (const entry of record.outbox) {
    if (entry.rejection === undefined) continue;
    const tempId = producedTempId(entry);
    if (tempId === undefined) continue;
    failedAddByTempId.set(tempId, entry);
    const deps = collectTransitiveDependents(
      record.outbox,
      new Set([entry.queued.uuid]),
    );
    dependentCountByUuid.set(entry.queued.uuid, Math.max(0, deps.size - 1));
  }

  return record.outbox.flatMap((entry) => {
    if (entry.rejection === undefined) return [];
    const { command } = entry.queued;
    const targetTitle = resolveTargetTitle(command, lookup);
    const dependentCount = dependentCountByUuid.get(entry.queued.uuid) ?? 0;
    const blockedBy = findBlockingFailedAdd(entry, failedAddByTempId);
    const cascadeHint = buildCascadeHint(blockedBy, dependentCount, lookup);
    return [
      {
        uuid: entry.queued.uuid,
        command,
        error: entry.rejection,
        actionLabel: commandActionLabel(command),
        ...(targetTitle === undefined ? {} : { targetTitle }),
        cleanError: cleanRejectionError(entry.rejection),
        ...(blockedBy === undefined
          ? {}
          : { blockedByUuid: blockedBy.queued.uuid }),
        ...(cascadeHint === undefined ? {} : { cascadeHint }),
        dependentCount,
      },
    ];
  });
}

export function retryOutboxDraft(
  record: WorkspaceRecord,
  uuid: string,
  replacement?: SyncCommand,
): WorkspaceRecord {
  const target = record.outbox.find(
    (entry) => entry.queued.uuid === uuid && entry.rejection !== undefined,
  );
  if (target === undefined) return record;

  const prerequisites = collectRejectedPrerequisites(record.outbox, uuid);
  const seeds = new Set<string>([uuid, ...prerequisites]);
  const toRetry = collectTransitiveDependents(record.outbox, seeds);

  const outbox = record.outbox.map((entry) => {
    if (!toRetry.has(entry.queued.uuid) || entry.rejection === undefined) {
      return entry;
    }
    const { rejection: _rejection, ...pending } = entry;
    return replacement !== undefined && entry.queued.uuid === uuid
      ? {
          ...pending,
          queued: remapQueued(
            { ...entry.queued, command: replacement },
            record.tempIdMapping,
          ),
        }
      : pending;
  });
  return projectWorkspace({ ...record, outbox });
}

export function discardOutboxDraftWithAttachments(
  record: WorkspaceRecord,
  uuid: string,
): { record: WorkspaceRecord; droppedAttachmentCommentIds: string[] } {
  const target = record.outbox.find(
    (entry) => entry.queued.uuid === uuid && entry.rejection !== undefined,
  );
  if (target === undefined) {
    return { record, droppedAttachmentCommentIds: [] };
  }
  const toRemove = collectTransitiveDependents(record.outbox, new Set([uuid]));
  const droppedAttachmentCommentIds: string[] = [];
  const outbox: OutboxEntry[] = [];
  for (const entry of record.outbox) {
    if (toRemove.has(entry.queued.uuid)) {
      const commentId = entryAttachmentCommentId(entry);
      if (commentId !== undefined) droppedAttachmentCommentIds.push(commentId);
      continue;
    }
    outbox.push(entry);
  }
  return {
    record: projectWorkspace({ ...record, outbox }),
    droppedAttachmentCommentIds,
  };
}
