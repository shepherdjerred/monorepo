import type { Prisma } from "#generated/prisma/client.ts";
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
import { transact, type Tx } from "#infrastructure/database.ts";
import { ArtifactsError } from "./errors.ts";
import { recordEvents } from "./events.ts";
import {
  presentState,
  STATE_INCLUDE,
  toJsonObject,
  type StateRow,
} from "./state-view.ts";
import { THREAD_INCLUDE, presentThread } from "./thread-view.ts";
import { addComment } from "./threads.ts";
import type { Caller, Deps } from "./types.ts";

type SaveInput = {
  readonly artifactId: string;
  readonly mode: "replace" | "patch";
  readonly data: StateObject;
  readonly versionId?: string | undefined;
  readonly expectedRevision?: number | undefined;
};

type SubmitInput = {
  readonly artifactId: string;
  readonly versionId?: string | undefined;
  readonly summary?: string | undefined;
};

function assertHuman(actor: Caller): void {
  if (actor.kind !== "human") {
    throw new ArtifactsError(
      "FORBIDDEN",
      "Only a human reviewer can modify artifact state",
    );
  }
}

async function lockArtifact(tx: Tx, artifactId: string) {
  await tx.$queryRaw`SELECT "id" FROM "Artifact" WHERE "id" = ${artifactId} FOR UPDATE`;
  const artifact = await tx.artifact.findFirst({
    where: { id: artifactId, deletedAt: null },
  });
  if (artifact === null) {
    throw new ArtifactsError("NOT_FOUND", "Artifact not found");
  }
  return artifact;
}

async function resolveOptionalVersion(
  tx: Tx,
  artifactId: string,
  versionId: string | undefined,
): Promise<string | null> {
  if (versionId === undefined) return null;
  const version = await tx.version.findFirst({
    where: { id: versionId, artifactId },
    select: { id: true },
  });
  if (version === null) {
    throw new ArtifactsError("NOT_FOUND", "Version not found on that artifact");
  }
  return version.id;
}

async function recordBoardStateUpdate(
  tx: Tx,
  options: {
    readonly boardId: string;
    readonly artifactId: string;
    readonly actorId: string;
    readonly requestId: string;
    readonly now: Date;
    readonly payload: Prisma.InputJsonObject;
  },
): Promise<void> {
  await tx.board.update({
    where: { id: options.boardId },
    data: { lastActivityAt: options.now },
  });
  await recordEvents(tx, [
    {
      boardId: options.boardId,
      kind: "state.updated",
      entityId: options.artifactId,
      actorId: options.actorId,
      requestId: options.requestId,
      payload: options.payload,
    },
  ]);
}

async function runSaveTx(
  tx: Tx,
  input: SaveInput,
  options: {
    readonly actor: Caller;
    readonly requestId: string;
    readonly now: Date;
  },
): Promise<StateRow> {
  const { actor, requestId, now } = options;
  const artifact = await lockArtifact(tx, input.artifactId);
  const resolvedVersionId = await resolveOptionalVersion(
    tx,
    artifact.id,
    input.versionId,
  );
  const existing = await tx.artifactState.findUnique({
    where: { artifactId: artifact.id },
  });
  if (
    input.expectedRevision !== undefined &&
    existing?.revision !== input.expectedRevision
  ) {
    throw new ArtifactsError(
      "CONFLICT",
      `State is at revision ${String(existing?.revision ?? 0)}`,
    );
  }
  const baseData =
    existing === null ? {} : StateObjectSchema.parse(existing.data);
  const merged =
    input.mode === "patch" ? mergeStatePatch(baseData, input.data) : input.data;
  const validated = StateObjectSchema.safeParse(merged);
  if (!validated.success) {
    throw new ArtifactsError(
      "BAD_REQUEST",
      validated.error.issues.map((issue) => issue.message).join("; "),
    );
  }
  const nextRevision = existing === null ? 1 : existing.revision + 1;
  const versionId =
    resolvedVersionId ?? existing?.versionId ?? artifact.currentVersionId;
  const fields = {
    data: toJsonObject(validated.data),
    revision: nextRevision,
    versionId,
    updatedById: actor.id,
    updatedAt: now,
  };
  const row = await tx.artifactState.upsert({
    where: { artifactId: artifact.id },
    create: { artifactId: artifact.id, ...fields },
    update: fields,
    include: STATE_INCLUDE,
  });
  await recordBoardStateUpdate(tx, {
    boardId: artifact.boardId,
    artifactId: artifact.id,
    actorId: actor.id,
    requestId,
    now,
    payload: { artifactId: artifact.id, revision: nextRevision },
  });
  return row;
}

async function resolveSubmissionThread(
  tx: Tx,
  options: {
    readonly boardId: string;
    readonly artifactId: string;
    readonly targetVersionId: string | null;
    readonly existingThreadId: string | null;
    readonly actorId: string;
  },
): Promise<{
  readonly thread: { id: string; boardId: string; artifactId: string | null };
  readonly created: boolean;
}> {
  const reusable =
    options.existingThreadId === null
      ? null
      : await tx.thread.findFirst({
          where: {
            id: options.existingThreadId,
            artifactId: options.artifactId,
          },
        });
  if (reusable === null) {
    const thread = await tx.thread.create({
      data: {
        boardId: options.boardId,
        artifactId: options.artifactId,
        versionId: options.targetVersionId,
        anchor: { type: "general" },
        createdById: options.actorId,
      },
    });
    return { thread, created: true };
  }
  if (reusable.state !== "open") {
    await tx.thread.update({
      where: { id: reusable.id },
      data: { state: "open", resolvedAt: null },
    });
  }
  return { thread: reusable, created: false };
}

async function runSubmitTx(
  tx: Tx,
  input: SubmitInput,
  options: {
    readonly actor: Caller;
    readonly requestId: string;
    readonly settle: number;
    readonly now: Date;
  },
): Promise<{ readonly stateRow: StateRow; readonly threadId: string }> {
  const { actor, requestId, settle, now } = options;
  const artifact = await lockArtifact(tx, input.artifactId);
  const existing = await tx.artifactState.findUnique({
    where: { artifactId: artifact.id },
  });
  if (existing === null) {
    throw new ArtifactsError(
      "BAD_REQUEST",
      "No saved state to submit for this artifact",
    );
  }
  const resolvedVersionId = await resolveOptionalVersion(
    tx,
    artifact.id,
    input.versionId,
  );
  const commentBody = formatStateSubmissionComment({
    artifactId: artifact.id,
    revision: existing.revision,
    data: StateObjectSchema.parse(existing.data),
    summary: input.summary,
  });
  const targetVersionId =
    resolvedVersionId ?? existing.versionId ?? artifact.currentVersionId;
  const { thread, created } = await resolveSubmissionThread(tx, {
    boardId: artifact.boardId,
    artifactId: artifact.id,
    targetVersionId,
    existingThreadId: existing.submissionThreadId,
    actorId: actor.id,
  });
  await addComment(
    tx,
    thread,
    { body: commentBody, settle, now },
    { actor, requestId },
  );
  const stateRow = await tx.artifactState.update({
    where: { artifactId: artifact.id },
    data: {
      versionId: targetVersionId,
      submittedAt: now,
      submittedRev: existing.revision,
      submissionThreadId: thread.id,
    },
    include: STATE_INCLUDE,
  });
  await tx.board.update({
    where: { id: artifact.boardId },
    data: { lastActivityAt: now },
  });
  await recordEvents(tx, [
    {
      boardId: artifact.boardId,
      kind: created ? "thread.created" : "thread.replied",
      entityId: thread.id,
      actorId: actor.id,
      requestId,
      payload: { threadId: thread.id, artifactId: artifact.id },
    },
    {
      boardId: artifact.boardId,
      kind: "state.submitted",
      entityId: artifact.id,
      actorId: actor.id,
      requestId,
      payload: {
        artifactId: artifact.id,
        revision: existing.revision,
        threadId: thread.id,
      },
    },
  ]);
  return { stateRow, threadId: thread.id };
}

export function createState(deps: Deps) {
  const { db } = deps;

  async function assertWritable(): Promise<void> {
    if (!(await deps.settings.value("artifactsEnabled"))) {
      throw new ArtifactsError("FORBIDDEN", "Artifacts is paused");
    }
  }

  return {
    async get(artifactId: string): Promise<ArtifactStateView | null> {
      const artifact = await db.artifact.findFirst({
        where: { id: artifactId, deletedAt: null },
        select: { id: true },
      });
      if (artifact === null) {
        throw new ArtifactsError("NOT_FOUND", "Artifact not found");
      }
      const row = await db.artifactState.findUnique({
        where: { artifactId },
        include: STATE_INCLUDE,
      });
      return row === null ? null : presentState(row);
    },

    async save(
      input: SaveInput,
      actor: Caller,
      requestId: string,
    ): Promise<ArtifactStateView> {
      await assertWritable();
      assertHuman(actor);
      const saved = await transact(db, (tx) =>
        runSaveTx(tx, input, { actor, requestId, now: deps.now() }),
      );
      return presentState(saved);
    },

    async reset(
      artifactId: string,
      actor: Caller,
      requestId: string,
    ): Promise<{ readonly ok: true }> {
      await assertWritable();
      assertHuman(actor);
      const now = deps.now();
      await transact(db, async (tx) => {
        const artifact = await lockArtifact(tx, artifactId);
        await tx.artifactState.deleteMany({ where: { artifactId } });
        await recordBoardStateUpdate(tx, {
          boardId: artifact.boardId,
          artifactId: artifact.id,
          actorId: actor.id,
          requestId,
          now,
          payload: { artifactId: artifact.id, reset: true },
        });
      });
      return { ok: true as const };
    },

    async submit(
      input: SubmitInput,
      actor: Caller,
      requestId: string,
    ): Promise<StateSubmitOutput> {
      await assertWritable();
      assertHuman(actor);
      const settle = await deps.settings.value("feedbackSettleSeconds");
      const { stateRow, threadId } = await transact(db, (tx) =>
        runSubmitTx(tx, input, { actor, requestId, settle, now: deps.now() }),
      );
      const threadRow = await db.thread.findUnique({
        where: { id: threadId },
        include: THREAD_INCLUDE,
      });
      if (threadRow === null) {
        throw new ArtifactsError("NOT_FOUND", "Submission thread not found");
      }
      return {
        state: presentState(stateRow),
        thread: presentThread(threadRow, settle, deps.now()),
      };
    },
  };
}
