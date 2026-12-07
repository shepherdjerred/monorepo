import type { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import {
  Priority,
  type VoiceNote,
  VoiceNoteStatus,
  type VoiceNoteSuggestedTask,
} from "../../protocol/generated.ts";
import { inferDeleteOrRestoreAction } from "../audit-diff.ts";
import {
  findSuggestedTargetProjectId,
  toProtocolVoiceNote,
} from "../mappers.ts";
import {
  buildSyncWhereClause,
  lockExistingPrismaUser,
} from "./prisma-helpers.ts";
import {
  createPrismaProject,
  listPrismaProjects,
  type PrismaSecondaryCtx,
} from "./prisma-secondary.ts";
import { createPrismaTask, getPrismaTask } from "./prisma-tasks.ts";
import { recordPrismaMutation, toInputJson } from "./prisma-tokens-audit.ts";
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

export const VOICE_NOTE_METADATA_SELECT = {
  id: true,
  userId: true,
  title: true,
  summary: true,
  transcript: true,
  rawTranscript: true,
  status: true,
  errorMessage: true,
  durationSeconds: true,
  audioMimeType: true,
  audioByteSize: true,
  sourceDevice: true,
  tags: true,
  suggestedTasks: true,
  recordedAt: true,
  processedAt: true,
  isArchived: true,
  isDeleted: true,
  createdAt: true,
  updatedAt: true,
} satisfies Prisma.VoiceNoteSelect;

function parseSuggestedDueDate(raw: string | undefined): Date | undefined {
  if (raw === undefined || !/^\d{4}-\d{2}-\d{2}$/.test(raw)) {
    return undefined;
  }
  const parsed = new Date(`${raw}T00:00:00.000Z`);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function buildVoiceNoteUpdateData(
  data: UpdateVoiceNoteInput,
  syncSeq: bigint,
): Prisma.VoiceNoteUpdateInput {
  const out: Prisma.VoiceNoteUpdateInput = { syncSeq };
  if (data.title !== undefined) {
    out.title = data.title;
  }
  if (data.summary !== undefined) {
    out.summary = data.summary;
  }
  if (data.transcript !== undefined) {
    out.transcript = data.transcript;
  }
  if (data.rawTranscript !== undefined) {
    out.rawTranscript = data.rawTranscript;
  }
  if (data.status !== undefined) {
    out.status = data.status;
  }
  if (data.errorMessage !== undefined) {
    out.errorMessage = data.errorMessage;
  }
  if (data.durationSeconds !== undefined) {
    out.durationSeconds = data.durationSeconds;
  }
  if (data.tags !== undefined) {
    out.tags = data.tags;
  }
  if (data.suggestedTasks !== undefined) {
    out.suggestedTasks = toInputJson(data.suggestedTasks);
  }
  if (data.processedAt !== undefined) {
    out.processedAt = data.processedAt;
  }
  if (data.isArchived !== undefined) {
    out.isArchived = data.isArchived;
  }
  if (data.isDeleted !== undefined) {
    out.isDeleted = data.isDeleted;
  }
  return out;
}

export async function createPrismaVoiceNote(
  ctx: PrismaSecondaryCtx,
  data: CreateVoiceNoteInput,
): Promise<CreateVoiceNoteResult> {
  if (data.id !== undefined && data.id !== "") {
    const existing = await ctx.prisma.voiceNote.findUnique({
      where: { id: data.id },
      select: VOICE_NOTE_METADATA_SELECT,
    });
    if (existing !== null) {
      if (existing.userId !== data.userId) {
        throw new EntityConflictError("VoiceNote", data.id);
      }
      return { voiceNote: toProtocolVoiceNote(existing), created: false };
    }
  }

  const syncSeq = await ctx.nextSyncSeq(data.userId);
  const created = await ctx.prisma.voiceNote.create({
    data: {
      id: data.id ?? crypto.randomUUID(),
      userId: data.userId,
      title: data.title ?? "",
      summary: data.summary ?? "",
      transcript: data.transcript ?? "",
      rawTranscript: data.rawTranscript ?? "",
      status: data.status ?? VoiceNoteStatus.Processing,
      errorMessage: data.errorMessage ?? null,
      durationSeconds: data.durationSeconds ?? 0,
      audioMimeType: data.audioMimeType,
      audioByteSize: data.audioByteSize,
      audioBytes: data.audioBytes,
      sourceDevice: data.sourceDevice ?? "unknown",
      tags: data.tags ?? [],
      suggestedTasks: toInputJson(data.suggestedTasks ?? []),
      recordedAt: data.recordedAt ?? new Date(),
      syncSeq,
    },
    select: VOICE_NOTE_METADATA_SELECT,
  });

  const mapped = toProtocolVoiceNote(created);
  await recordPrismaMutation(ctx.prisma, {
    userId: data.userId,
    syncSeq,
    entityType: "voice_note",
    entityId: mapped.id,
    action: ctx.audit?.actionHint ?? "create",
    audit: ctx.audit,
    before: null,
    after: mapped,
    onCommit: ctx.onCommit,
  });
  return { voiceNote: mapped, created: true };
}

export async function updatePrismaVoiceNote(
  ctx: PrismaSecondaryCtx,
  id: string,
  userId: string,
  data: UpdateVoiceNoteInput,
): Promise<VoiceNote | null> {
  await lockExistingPrismaUser(ctx.prisma, userId);
  const existing = await ctx.prisma.voiceNote.findFirst({
    where: { id, userId },
    select: VOICE_NOTE_METADATA_SELECT,
  });
  if (existing === null) {
    return null;
  }
  const before = toProtocolVoiceNote(existing);
  const syncSeq = await ctx.nextSyncSeq(userId);
  const updated = await ctx.prisma.voiceNote.update({
    where: { id },
    data: buildVoiceNoteUpdateData(data, syncSeq),
    select: VOICE_NOTE_METADATA_SELECT,
  });
  const after = toProtocolVoiceNote(updated);
  await recordPrismaMutation(ctx.prisma, {
    userId,
    syncSeq,
    entityType: "voice_note",
    entityId: id,
    action: inferDeleteOrRestoreAction(
      before.is_deleted,
      after.is_deleted,
      ctx.audit?.actionHint,
    ),
    audit: ctx.audit,
    before,
    after,
    onCommit: ctx.onCommit,
  });
  return after;
}

export async function deletePrismaVoiceNote(
  ctx: PrismaSecondaryCtx,
  id: string,
  userId: string,
): Promise<boolean> {
  await lockExistingPrismaUser(ctx.prisma, userId);
  const existing = await ctx.prisma.voiceNote.findFirst({
    where: { id, userId },
    select: VOICE_NOTE_METADATA_SELECT,
  });
  if (existing === null) {
    return false;
  }
  const before = toProtocolVoiceNote(existing);
  const syncSeq = await ctx.nextSyncSeq(userId);
  const updated = await ctx.prisma.voiceNote.update({
    where: { id },
    data: { isDeleted: true, syncSeq },
    select: VOICE_NOTE_METADATA_SELECT,
  });
  await recordPrismaMutation(ctx.prisma, {
    userId,
    syncSeq,
    entityType: "voice_note",
    entityId: id,
    action: "delete",
    audit: ctx.audit,
    before,
    after: toProtocolVoiceNote(updated),
    onCommit: ctx.onCommit,
  });
  return true;
}

export async function getPrismaVoiceNote(
  prisma: PrismaClient | Prisma.TransactionClient,
  id: string,
  userId?: string,
): Promise<VoiceNote | null> {
  const where: Prisma.VoiceNoteWhereInput = { id };
  if (userId !== undefined && userId !== "") {
    where.userId = userId;
  }
  const row = await prisma.voiceNote.findFirst({
    where,
    select: VOICE_NOTE_METADATA_SELECT,
  });
  return row === null ? null : toProtocolVoiceNote(row);
}

export async function listPrismaVoiceNotes(
  prisma: PrismaClient | Prisma.TransactionClient,
  filter: ListVoiceNotesFilter,
): Promise<VoiceNote[]> {
  const where: Prisma.VoiceNoteWhereInput = {
    userId: filter.userId,
    ...buildSyncWhereClause(filter),
  };
  if (filter.includeArchived !== true) {
    where.isArchived = false;
  }
  if (filter.status !== undefined) {
    where.status = filter.status;
  }
  if (filter.tag !== undefined && filter.tag.trim() !== "") {
    where.tags = { has: filter.tag.trim() };
  }
  const query = filter.q?.trim();
  const rows = await prisma.voiceNote.findMany({
    where,
    select: VOICE_NOTE_METADATA_SELECT,
    orderBy: [{ recordedAt: "desc" }, { createdAt: "desc" }],
  });
  let mapped = rows.map((row) => toProtocolVoiceNote(row));
  if (query !== undefined && query !== "") {
    const needle = query.toLowerCase();
    mapped = mapped.filter(
      (note) =>
        note.title.toLowerCase().includes(needle) ||
        note.summary.toLowerCase().includes(needle) ||
        note.transcript.toLowerCase().includes(needle) ||
        note.tags.some((t) => t.toLowerCase().includes(needle)),
    );
  }
  const start = filter.offset ?? 0;
  return filter.limit === undefined
    ? mapped.slice(start)
    : mapped.slice(start, start + filter.limit);
}

export async function getPrismaVoiceNoteAudio(
  prisma: PrismaClient | Prisma.TransactionClient,
  id: string,
  userId: string,
): Promise<VoiceNoteAudio | null> {
  const row = await prisma.voiceNote.findFirst({
    where: { id, userId, isDeleted: false },
    select: {
      audioBytes: true,
      audioMimeType: true,
      audioByteSize: true,
    },
  });
  if (row === null) {
    return null;
  }
  return {
    audioBytes: Uint8Array.from(row.audioBytes),
    audioMimeType: row.audioMimeType,
    audioByteSize: row.audioByteSize,
  };
}

export async function listPendingPrismaVoiceNoteIds(
  prisma: PrismaClient | Prisma.TransactionClient,
): Promise<PendingVoiceNoteRef[]> {
  const rows = await prisma.voiceNote.findMany({
    where: {
      isDeleted: false,
      status: { in: [VoiceNoteStatus.Pending, VoiceNoteStatus.Processing] },
    },
    select: { id: true, userId: true },
    orderBy: { createdAt: "asc" },
  });
  return rows;
}

async function resolvePrismaTargetProjectId(
  ctx: PrismaSecondaryCtx,
  userId: string,
  suggestedProjectName: string | undefined,
): Promise<string> {
  const projects = await listPrismaProjects(ctx, {
    userId,
    includeDeleted: false,
  });
  const matchedId = findSuggestedTargetProjectId(
    projects,
    suggestedProjectName,
  );
  if (matchedId !== undefined) {
    return matchedId;
  }
  const createdInbox = await createPrismaProject(
    { ...ctx, audit: undefined },
    {
      userId,
      name: "Inbox",
      isInbox: true,
    },
  );
  return createdInbox.id;
}

async function loadActivePrismaVoiceNote(
  ctx: PrismaSecondaryCtx,
  voiceNoteId: string,
  userId: string,
): Promise<VoiceNote> {
  await lockExistingPrismaUser(ctx.prisma, userId);
  const existing = await ctx.prisma.voiceNote.findFirst({
    where: { id: voiceNoteId, userId, isDeleted: false },
    select: VOICE_NOTE_METADATA_SELECT,
  });
  if (existing === null) {
    throw new EntityNotFoundError("VoiceNote", voiceNoteId);
  }
  return toProtocolVoiceNote(existing);
}

async function persistPrismaSuggestedTasks(
  ctx: PrismaSecondaryCtx,
  userId: string,
  before: VoiceNote,
  nextSuggested: VoiceNoteSuggestedTask[],
): Promise<VoiceNote> {
  const syncSeq = await ctx.nextSyncSeq(userId);
  const updated = await ctx.prisma.voiceNote.update({
    where: { id: before.id },
    data: {
      suggestedTasks: toInputJson(nextSuggested),
      syncSeq,
    },
    select: VOICE_NOTE_METADATA_SELECT,
  });
  const after = toProtocolVoiceNote(updated);
  await recordPrismaMutation(ctx.prisma, {
    userId,
    syncSeq,
    entityType: "voice_note",
    entityId: before.id,
    action: "update",
    audit: ctx.audit,
    before,
    after,
    onCommit: ctx.onCommit,
  });
  return after;
}

export async function promotePrismaVoiceNoteSuggestedTask(
  ctx: PrismaSecondaryCtx,
  voiceNoteId: string,
  suggestedTaskId: string,
  userId: string,
): Promise<PromoteVoiceNoteSuggestedTaskResult> {
  const before = await loadActivePrismaVoiceNote(ctx, voiceNoteId, userId);
  const suggested = before.suggested_tasks.find(
    (item) => item.id === suggestedTaskId,
  );
  if (suggested === undefined) {
    throw new EntityNotFoundError("VoiceNoteSuggestedTask", suggestedTaskId);
  }

  if (
    suggested.created_task_id !== undefined &&
    suggested.created_task_id !== ""
  ) {
    const existingTask = await getPrismaTask(
      ctx.prisma,
      suggested.created_task_id,
      userId,
    );
    if (existingTask !== null) {
      return { task: existingTask, voiceNote: before };
    }
  }

  const projectId = await resolvePrismaTargetProjectId(
    ctx,
    userId,
    suggested.suggested_project_name,
  );
  const task = await createPrismaTask(ctx, {
    userId,
    projectId,
    title: suggested.title,
    description: suggested.description,
    priority: suggested.suggested_priority ?? Priority.P4,
    dueDate: parseSuggestedDueDate(suggested.suggested_due_date),
  });

  const nextSuggested: VoiceNoteSuggestedTask[] = before.suggested_tasks.map(
    (item) =>
      item.id === suggestedTaskId
        ? { ...item, created_task_id: task.id, dismissed: false }
        : item,
  );
  const after = await persistPrismaSuggestedTasks(
    ctx,
    userId,
    before,
    nextSuggested,
  );
  return { task, voiceNote: after };
}

export async function dismissPrismaVoiceNoteSuggestedTask(
  ctx: PrismaSecondaryCtx,
  voiceNoteId: string,
  suggestedTaskId: string,
  userId: string,
): Promise<VoiceNote> {
  const before = await loadActivePrismaVoiceNote(ctx, voiceNoteId, userId);
  const found = before.suggested_tasks.some(
    (item) => item.id === suggestedTaskId,
  );
  if (!found) {
    throw new EntityNotFoundError("VoiceNoteSuggestedTask", suggestedTaskId);
  }

  const nextSuggested: VoiceNoteSuggestedTask[] = before.suggested_tasks.map(
    (item) =>
      item.id === suggestedTaskId ? { ...item, dismissed: true } : item,
  );
  return await persistPrismaSuggestedTasks(ctx, userId, before, nextSuggested);
}
