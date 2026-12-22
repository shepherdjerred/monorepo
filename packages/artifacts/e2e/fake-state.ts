/** In-memory ArtifactState mirror of `src/application/state.ts` for E2E tests. */
import { TRPCError } from "@trpc/server";
import type { Actor } from "#shared/contract.ts";
import type {
  ArtifactStateView,
  StateSubmitOutput,
} from "#shared/procedures.ts";
import {
  formatStateSubmissionComment,
  mergeStatePatch,
  StateObjectSchema,
  type StateObject,
} from "#shared/state.ts";
import {
  bumpActivity,
  requireArtifact,
  requireBoard,
  requireVersion,
} from "./fake-boards.ts";
import { emitChange } from "./fake-hub.ts";
import { createThread, replyToThread, setThreadState } from "./fake-threads.ts";
import {
  actorRef,
  badRequest,
  iso,
  type ArtifactStateRec,
  type Store,
} from "./fake-types.ts";

function assertHuman(actor: Actor): void {
  if (actor.kind !== "human") {
    throw new TRPCError({
      code: "FORBIDDEN",
      message: "Only a human reviewer can modify artifact state",
    });
  }
}

function viewState(record: ArtifactStateRec): ArtifactStateView {
  return {
    artifactId: record.artifactId,
    data: structuredClone(record.data),
    revision: record.revision,
    versionId: record.versionId,
    updatedBy: record.updatedBy,
    updatedAt: iso(record.updatedAt),
    submittedAt: record.submittedAt === null ? null : iso(record.submittedAt),
    submittedRev: record.submittedRev,
    submissionThreadId: record.submissionThreadId,
  };
}

export function getState(
  store: Store,
  artifactId: string,
): ArtifactStateView | null {
  requireArtifact(store, artifactId);
  const record = store.states.get(artifactId);
  return record === undefined ? null : viewState(record);
}

function resolveNextData(
  existing: ArtifactStateRec | undefined,
  mode: "replace" | "patch",
  data: StateObject,
): StateObject {
  const merged =
    existing !== undefined && mode === "patch"
      ? mergeStatePatch(existing.data, data)
      : data;
  const checked = StateObjectSchema.safeParse(merged);
  if (!checked.success) {
    throw badRequest(checked.error.issues.map((i) => i.message).join("; "));
  }
  return structuredClone(checked.data);
}

function assertVersionBelongs(
  store: Store,
  artifactId: string,
  versionId: string | undefined,
): void {
  if (versionId === undefined) return;
  const version = requireVersion(store, versionId);
  if (version.artifactId !== artifactId) {
    throw badRequest("version does not belong to artifact");
  }
}

function assertExpectedRevision(
  existing: ArtifactStateRec | undefined,
  expectedRevision: number | undefined,
): void {
  if (expectedRevision === undefined) return;
  if (existing?.revision !== expectedRevision) {
    throw new TRPCError({
      code: "CONFLICT",
      message: `State is at revision ${String(existing?.revision ?? 0)}`,
    });
  }
}

export function saveState(
  store: Store,
  actor: Actor,
  input: {
    readonly artifactId: string;
    readonly mode: "replace" | "patch";
    readonly data: StateObject;
    readonly versionId?: string | undefined;
    readonly expectedRevision?: number | undefined;
  },
): ArtifactStateView {
  assertHuman(actor);
  const artifact = requireArtifact(store, input.artifactId);
  assertVersionBelongs(store, artifact.id, input.versionId);
  const existing = store.states.get(artifact.id);
  assertExpectedRevision(existing, input.expectedRevision);
  const now = store.options.now();
  const next: ArtifactStateRec = {
    artifactId: artifact.id,
    data: resolveNextData(existing, input.mode, input.data),
    revision: existing === undefined ? 1 : existing.revision + 1,
    versionId:
      input.versionId ?? existing?.versionId ?? artifact.currentVersionId,
    updatedBy: actorRef(actor),
    updatedAt: now,
    submittedAt: existing?.submittedAt ?? null,
    submittedRev: existing?.submittedRev ?? null,
    submissionThreadId: existing?.submissionThreadId ?? null,
  };
  store.states.set(artifact.id, next);
  const board = store.boards.get(artifact.boardId);
  if (board !== undefined) bumpActivity(store, board);
  emitChange(store, artifact.boardId, "state.updated", artifact.id);
  return viewState(next);
}

export function resetState(
  store: Store,
  actor: Actor,
  artifactId: string,
): { readonly ok: true } {
  assertHuman(actor);
  const artifact = requireArtifact(store, artifactId);
  store.states.delete(artifact.id);
  const board = store.boards.get(artifact.boardId);
  if (board !== undefined) bumpActivity(store, board);
  emitChange(store, artifact.boardId, "state.updated", artifact.id);
  return { ok: true as const };
}

export function submitState(
  store: Store,
  actor: Actor,
  input: {
    readonly artifactId: string;
    readonly versionId?: string | undefined;
    readonly summary?: string | undefined;
  },
): StateSubmitOutput {
  assertHuman(actor);
  const artifact = requireArtifact(store, input.artifactId);
  const board = store.boards.get(artifact.boardId);
  if (board === undefined) throw badRequest("board not found");
  const existing = store.states.get(artifact.id);
  if (existing === undefined) {
    throw badRequest("No saved state to submit for this artifact");
  }
  const targetVersionId =
    input.versionId ?? existing.versionId ?? artifact.currentVersionId;
  if (targetVersionId !== null) {
    const version = requireVersion(store, targetVersionId);
    if (version.artifactId !== artifact.id) {
      throw badRequest("version does not belong to artifact");
    }
  }
  const body = formatStateSubmissionComment({
    artifactId: artifact.id,
    revision: existing.revision,
    data: existing.data,
    summary: input.summary,
  });
  const reusable =
    existing.submissionThreadId === null
      ? undefined
      : store.threads.get(existing.submissionThreadId);
  let thread;
  if (reusable !== undefined && reusable.artifactId === artifact.id) {
    if (reusable.state === "resolved") {
      setThreadState(store, actor, reusable, "open");
    }
    thread = replyToThread(store, actor, {
      threadId: reusable.id,
      body,
      resolve: false,
    });
  } else {
    thread = createThread(store, actor, {
      board: requireBoard(store, board.slug).slug,
      artifactId: artifact.id,
      versionId: targetVersionId ?? undefined,
      anchor: { type: "general" },
      body,
    });
  }
  const now = store.options.now();
  existing.versionId = targetVersionId;
  existing.submittedAt = now;
  existing.submittedRev = existing.revision;
  existing.submissionThreadId = thread.id;
  bumpActivity(store, board);
  emitChange(store, artifact.boardId, "state.submitted", artifact.id);
  return { state: viewState(existing), thread };
}
