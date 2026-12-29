import { Prisma } from "#generated/prisma/client.ts";
import {
  CreateUploadRequestSchema,
  type CommitUploadResponse,
  type CreateUploadRequest,
} from "#shared/contract.ts";
import type { Workbook } from "#shared/workbook.ts";
import { inferKind } from "#domain/artifact-kind.ts";
import { mintContentToken } from "#domain/paths.ts";
import type { PublishedArtifactEvent } from "#infrastructure/agents-registry.ts";
import type { Tx } from "#infrastructure/database.ts";
import { applyOpsLocked, lockBoardById } from "./boards.ts";
import { ArtifactsError } from "./errors.ts";
import { recordEvents } from "./events.ts";
import type { Audit, Deps } from "./types.ts";

const DEFAULT_FRAME = { w: 1200, h: 800 };

export type SessionRow = Prisma.UploadSessionGetPayload<{
  include: { files: true };
}>;

export type WorkbookCommit = {
  readonly snapshot: Workbook;
  readonly inputRequestId?: string | undefined;
};

export async function missingDigests(
  tx: Pick<Tx, "blob">,
  digests: string[],
): Promise<string[]> {
  const present = await tx.blob.findMany({
    where: { sha256: { in: digests } },
    select: { sha256: true },
  });
  const have = new Set(present.map((blob) => blob.sha256));
  return [...new Set(digests)].filter((digest) => !have.has(digest));
}

function placementOf(request: CreateUploadRequest) {
  if (request.placement !== undefined) return request.placement;
  return request.viewport === undefined
    ? DEFAULT_FRAME
    : { w: request.viewport.width, h: request.viewport.height };
}

/**
 * The artifact a commit adds a version to, creating it for a first publish.
 * Locks the row, then checks the caller's compare-and-set token and that
 * every blob exists. Returns the artifact id.
 */
async function resolveArtifact(
  tx: Tx,
  session: SessionRow & { board: { id: string } },
  request: CreateUploadRequest,
  commit: { owner: string; missing: string[] },
): Promise<string> {
  if (session.artifactId !== null) {
    const rows = await tx.$queryRaw<{ currentVersionId: string | null }[]>`
      SELECT "currentVersionId" FROM "Artifact" WHERE "id" = ${session.artifactId} AND "deletedAt" IS NULL FOR UPDATE`;
    const locked = rows[0];
    if (locked === undefined)
      throw new ArtifactsError("NOT_FOUND", "Artifact not found");
    if (locked.currentVersionId !== session.expectedCurrentVersionId)
      throw new ArtifactsError("CONFLICT", "The artifact has a newer version", {
        currentVersionId: locked.currentVersionId,
      });
    if (request.kind === "workbook" && locked.currentVersionId !== null) {
      const version = await tx.version.findUniqueOrThrow({
        where: { id: locked.currentVersionId },
        select: { purgedAt: true },
      });
      if (version.purgedAt !== null)
        throw new ArtifactsError("GONE", "Workbook revision was purged");
    }
  }
  if (commit.missing.length > 0)
    throw new ArtifactsError("CONFLICT", "Some blobs have not been uploaded", {
      missing: commit.missing,
    });
  if (session.artifactId !== null) return session.artifactId;
  const created = await tx.artifact.create({
    data: {
      boardId: session.board.id,
      title: request.title,
      kind: request.kind ?? inferKind(request),
      ownerKey: commit.owner,
    },
  });
  return created.id;
}

export async function commitLocked(
  tx: Tx,
  deps: Deps,
  uploadId: string,
  audit: Audit & { readonly workbook?: WorkbookCommit | undefined },
): Promise<{
  response: CommitUploadResponse;
  published?: PublishedArtifactEvent;
}> {
  const { workbook } = audit;
  await tx.$queryRaw`SELECT "id" FROM "UploadSession" WHERE "id" = ${uploadId} FOR UPDATE`;
  const session = await tx.uploadSession.findUnique({
    where: { id: uploadId },
    include: { files: true, board: true },
  });
  if (session === null)
    throw new ArtifactsError("NOT_FOUND", "Upload not found");
  if (
    session.idempotencyKey.startsWith("workbook-") !==
    (workbook !== undefined)
  )
    throw new ArtifactsError(
      "FORBIDDEN",
      "Use the workbook procedures to edit workbooks",
    );
  if (session.committedVersionId !== null) {
    const version = await tx.version.findUniqueOrThrow({
      where: { id: session.committedVersionId },
    });
    return {
      response: {
        artifactId: version.artifactId,
        versionId: version.id,
        number: version.number,
        reviewUrl: `${deps.origins.app}/a/${version.artifactId}`,
        boardUrl: `${deps.origins.app}/b/${session.board.slug}`,
        deduplicated: true,
      },
    };
  }
  if (session.expiresAt <= deps.now())
    throw new ArtifactsError("GONE", "The upload expired");
  const request = CreateUploadRequestSchema.parse(session.request);
  const board = await lockBoardById(tx, session.boardId);
  const missing = await missingDigests(
    tx,
    session.files.map((file) => file.sha256),
  );
  const artifactId = await resolveArtifact(tx, session, request, {
    owner: audit.actor.workspaceKey ?? audit.actor.key,
    missing,
  });
  const total = session.files.reduce((sum, file) => sum + Number(file.size), 0);
  const artifact = await tx.artifact.update({
    where: { id: artifactId },
    data: { versionCounter: { increment: 1 } },
  });
  const version = await tx.version.create({
    data: {
      artifactId,
      number: artifact.versionCounter,
      contentToken: mintContentToken(),
      entryPath: request.entryPath,
      totalBytes: BigInt(total),
      note: request.note ?? "",
      viewport: request.viewport ?? Prisma.DbNull,
      publisherId: session.createdById,
      uploadId: session.id,
      files: {
        create: session.files.map((file) => ({
          path: file.path,
          sha256: file.sha256,
          mediaType: file.mediaType,
        })),
      },
      ...(workbook === undefined
        ? {}
        : { workbook: { create: { document: workbook.snapshot } } }),
    },
  });
  await tx.artifact.update({
    where: { id: artifactId },
    data: {
      currentVersionId: version.id,
      ...(workbook === undefined ? { title: request.title } : {}),
    },
  });
  await tx.uploadSession.update({
    where: { id: session.id },
    data: { committedVersionId: version.id, artifactId },
  });
  await tx.board.update({
    where: { id: board.id },
    data: { lastActivityAt: deps.now(), archivedAt: null, expiredAt: null },
  });
  await applyOpsLocked(
    tx,
    board,
    [{ op: "placeFrame", artifactId, ...placementOf(request) }],
    audit,
  );
  await recordEvents(tx, [
    {
      boardId: board.id,
      kind: "version.committed",
      entityId: version.id,
      actorId: audit.actor.id,
      requestId: audit.requestId,
      payload: { artifactId, number: version.number },
    },
  ]);
  if (workbook?.inputRequestId !== undefined) {
    // A concurrent submit closes the grant before the new snapshot can commit.
    const result = await tx.workbookInputRequest.updateMany({
      where: {
        id: workbook.inputRequestId,
        artifactId,
        submittedRevision: null,
      },
      data: { savedRevision: version.number },
    });
    if (result.count !== 1) {
      throw new ArtifactsError(
        "FORBIDDEN",
        "This workbook input has already been submitted",
      );
    }
  }
  const reviewUrl = `${deps.origins.app}/a/${artifactId}`;
  return {
    response: {
      artifactId,
      versionId: version.id,
      number: version.number,
      reviewUrl,
      boardUrl: `${deps.origins.app}/b/${session.board.slug}`,
      deduplicated: false,
    },
    published: {
      artifactId,
      kind: artifact.kind,
      boardSlug: session.board.slug,
      versionNumber: version.number,
      title: request.title,
      entryPath: request.entryPath,
      reviewUrl,
    },
  };
}
