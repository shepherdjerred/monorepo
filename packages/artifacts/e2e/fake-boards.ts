/** Boards, artifacts and versions: serializers, the board-index operations and deletion. */
import { TRPCError } from "@trpc/server";
import type { z } from "zod";
import {
  BoardIndexSchema,
  EMPTY_BOARD_INDEX,
  LIMIT_DEFAULTS,
  type ArtifactKind,
  type BoardIndex,
  type BoardOp,
} from "#shared/contract.ts";
import type {
  ArtifactDetailSchema,
  ArtifactSummarySchema,
  BoardDocumentSchema,
  BoardOwner,
  BoardSummarySchema,
  VersionSummarySchema,
  VersionViewSchema,
} from "#shared/procedures.ts";
import { applyBoardOps } from "#domain/board-ops.ts";
import { emitChange } from "./fake-hub.ts";
import {
  badRequest,
  contentUrlOf,
  iso,
  notFound,
  type ArtifactRec,
  type BoardRec,
  type Store,
  type VersionRec,
} from "./fake-types.ts";

const DAY_MS = 86_400_000;

const DEFAULT_SIZE: Record<ArtifactKind, { w: number; h: number }> = {
  html: { w: 640, h: 420 },
  site: { w: 640, h: 420 },
  image: { w: 400, h: 300 },
  video: { w: 480, h: 270 },
  pdf: { w: 360, h: 480 },
  markdown: { w: 420, h: 520 },
  cast: { w: 560, h: 340 },
  mermaid: { w: 480, h: 360 },
  file: { w: 240, h: 120 },
  workbook: { w: 1200, h: 800 },
};

export function defaultFrameSize(kind: ArtifactKind): { w: number; h: number } {
  return DEFAULT_SIZE[kind];
}

// ── Lookups ─────────────────────────────────────────────────────────────────

export function boardBySlug(store: Store, slug: string): BoardRec | undefined {
  for (const board of store.boards.values())
    if (board.slug === slug) return board;
  return undefined;
}

export function requireBoard(store: Store, slug: string): BoardRec {
  const board = boardBySlug(store, slug);
  if (board === undefined) throw notFound(`board ${slug}`);
  return board;
}

export function requireArtifact(store: Store, id: string): ArtifactRec {
  const artifact = store.artifacts.get(id);
  if (artifact === undefined) throw notFound(`artifact ${id}`);
  return artifact;
}

export function requireVersion(store: Store, id: string): VersionRec {
  const version = store.versions.get(id);
  if (version === undefined) throw notFound(`version ${id}`);
  return version;
}

export function currentVersionOf(
  store: Store,
  artifact: ArtifactRec,
): VersionRec | null {
  return artifact.currentVersionId === null
    ? null
    : (store.versions.get(artifact.currentVersionId) ?? null);
}

export function boardMatchesState(
  board: BoardRec,
  state: "active" | "archived" | "kept" | "all",
): boolean {
  const matches = {
    active: board.archivedAt === null,
    archived: board.archivedAt !== null,
    kept: board.keep,
    all: true,
  };
  return matches[state];
}

export function createBoard(
  store: Store,
  slug: string,
  title: string,
  description = "",
): BoardRec {
  const now = store.options.now();
  const board: BoardRec = {
    id: crypto.randomUUID(),
    slug,
    title,
    description,
    index: structuredClone(EMPTY_BOARD_INDEX),
    revision: 1,
    keep: false,
    createdAt: now,
    lastActivityAt: now,
    archivedAt: null,
  };
  store.boards.set(board.id, board);
  emitChange(store, board.id, "board.created", board.id);
  return board;
}

export function bumpActivity(store: Store, board: BoardRec): void {
  board.lastActivityAt = store.options.now();
}

// ── Serializers ─────────────────────────────────────────────────────────────

export function artifactsOf(store: Store, board: BoardRec): ArtifactRec[] {
  return [...store.artifacts.values()].filter(
    (artifact) => artifact.boardId === board.id,
  );
}

function deviceFromWorkspaceKey(
  workspaceKey: string | undefined,
): string | null {
  if (workspaceKey === undefined) return null;
  const sep = workspaceKey.indexOf(":");
  if (sep <= 0) return null;
  const prefix = workspaceKey.slice(0, sep).trim();
  return prefix.length > 0 ? prefix : null;
}

function isNewerVersion(
  candidate: VersionRec,
  current: VersionRec | null,
): boolean {
  if (current === null) return true;
  if (candidate.createdAt !== current.createdAt) {
    return candidate.createdAt > current.createdAt;
  }
  return candidate.id > current.id;
}

function latestVersionOfBoard(
  store: Store,
  artifacts: readonly ArtifactRec[],
): VersionRec | null {
  let latest: VersionRec | null = null;
  for (const artifact of artifacts) {
    for (const id of artifact.versionIds) {
      const version = store.versions.get(id);
      if (version !== undefined && isNewerVersion(version, latest)) {
        latest = version;
      }
    }
  }
  return latest;
}

function ownerOfBoard(
  store: Store,
  artifacts: readonly ArtifactRec[],
): BoardOwner | null {
  const latest = latestVersionOfBoard(store, artifacts);
  if (latest === null) return null;
  const actor = store.actors.get(latest.publisher.key);
  const metadata = actor?.metadata;
  return {
    key: latest.publisher.key,
    kind: latest.publisher.kind,
    name: latest.publisher.name,
    harness: metadata?.harness ?? null,
    device:
      metadata?.machineId ??
      metadata?.hostname ??
      deviceFromWorkspaceKey(actor?.workspaceKey) ??
      null,
    worktree: metadata?.worktree ?? null,
    branch: metadata?.branch ?? null,
    status: null,
    agentUrl: null,
  };
}

export function summarizeBoard(
  store: Store,
  board: BoardRec,
): z.input<typeof BoardSummarySchema> {
  const blobs = new Map<string, number>();
  const artifacts = artifactsOf(store, board);
  for (const artifact of artifacts)
    for (const id of artifact.versionIds)
      for (const file of store.versions.get(id)?.files ?? [])
        blobs.set(file.sha256, file.size);
  let expiresAt: string | null = null;
  if (!board.keep) {
    expiresAt =
      board.archivedAt === null
        ? iso(board.lastActivityAt + LIMIT_DEFAULTS.boardIdleDays * DAY_MS)
        : iso(board.archivedAt + LIMIT_DEFAULTS.archiveGraceDays * DAY_MS);
  }
  return {
    id: board.id,
    slug: board.slug,
    title: board.title,
    description: board.description,
    owner: ownerOfBoard(store, artifacts),
    revision: board.revision,
    keep: board.keep,
    createdAt: iso(board.createdAt),
    lastActivityAt: iso(board.lastActivityAt),
    archivedAt: board.archivedAt === null ? null : iso(board.archivedAt),
    expiredAt: null,
    expiresAt,
    artifactCount: artifacts.length,
    totalBytes: [...blobs.values()].reduce((sum, size) => sum + size, 0),
  };
}

export function documentOf(
  board: BoardRec,
): z.input<typeof BoardDocumentSchema> {
  return { revision: board.revision, index: structuredClone(board.index) };
}

function totalBytes(version: VersionRec): number {
  return version.files.reduce((sum, file) => sum + file.size, 0);
}

export function summarizeVersion(
  version: VersionRec,
): z.input<typeof VersionSummarySchema> {
  return {
    id: version.id,
    artifactId: version.artifactId,
    number: version.number,
    entryPath: version.entryPath,
    totalBytes: totalBytes(version),
    fileCount: version.files.length,
    note: version.note,
    viewport: version.viewport,
    createdAt: iso(version.createdAt),
    publisher: version.publisher,
    purged: false,
  };
}

export function viewVersion(
  store: Store,
  version: VersionRec,
): z.input<typeof VersionViewSchema> {
  return {
    ...summarizeVersion(version),
    contentUrl: contentUrlOf(store, version),
    files: version.files.map((file) => ({ ...file })),
  };
}

export function summarizeArtifact(
  store: Store,
  artifact: ArtifactRec,
): z.input<typeof ArtifactSummarySchema> {
  const board = store.boards.get(artifact.boardId);
  if (board === undefined) throw notFound(`board ${artifact.boardId}`);
  const current = currentVersionOf(store, artifact);
  const openThreadCount = [...store.threads.values()].filter(
    (thread) => thread.artifactId === artifact.id && thread.state === "open",
  ).length;
  return {
    id: artifact.id,
    boardId: board.id,
    boardSlug: board.slug,
    boardTitle: board.title,
    title: artifact.title,
    kind: artifact.kind,
    ownerKey: artifact.ownerKey,
    createdAt: iso(artifact.createdAt),
    versionCount: artifact.versionIds.length,
    openThreadCount,
    currentVersion: current === null ? null : summarizeVersion(current),
  };
}

export function detailArtifact(
  store: Store,
  artifact: ArtifactRec,
): z.input<typeof ArtifactDetailSchema> {
  const current = currentVersionOf(store, artifact);
  return {
    ...summarizeArtifact(store, artifact),
    current: current === null ? null : viewVersion(store, current),
  };
}

// ── Board index operations ──────────────────────────────────────────────────

function validateOp(store: Store, board: BoardRec, op: BoardOp): void {
  if (op.op === "placeFrame" && !store.artifacts.has(op.artifactId)) {
    throw notFound(`artifact ${op.artifactId}`);
  }
  if (op.op === "setLaunch" && op.launch.artifactId !== undefined) {
    const artifact = store.artifacts.get(op.launch.artifactId);
    if (artifact?.boardId !== board.id) {
      throw badRequest("launch.artifactId is not on this board");
    }
  }
}

/** Replaces the stored index with an already validated one and wakes the streams. */
export function commitIndex(
  store: Store,
  board: BoardRec,
  index: BoardIndex,
): void {
  board.index = index;
  board.revision += 1;
  bumpActivity(store, board);
  emitChange(store, board.id, "board.index", String(board.revision));
}

/** Merges `ops` into the board; like the real `boards.apply` it is never refused on revision. */
export function applyOps(
  store: Store,
  board: BoardRec,
  ops: readonly BoardOp[],
): void {
  for (const op of ops) validateOp(store, board, op);
  const index = applyBoardOps(structuredClone(board.index), [...ops]);
  const checked = BoardIndexSchema.safeParse(index);
  if (!checked.success)
    throw new TRPCError({
      code: "BAD_REQUEST",
      message: checked.error.issues.map((issue) => issue.message).join("; "),
    });
  commitIndex(store, board, checked.data);
}

/** A whole-document replacement must only reference artifacts of the board. */
export function assertFramesOnBoard(
  store: Store,
  board: BoardRec,
  index: BoardIndex,
): void {
  for (const id of Object.keys(index.frames))
    if (store.artifacts.get(id)?.boardId !== board.id)
      throw badRequest(`frame ${id} is not an artifact of this board`);
}

export function deleteArtifact(store: Store, artifact: ArtifactRec): void {
  const board = store.boards.get(artifact.boardId);
  for (const id of artifact.versionIds) {
    const version = store.versions.get(id);
    if (version !== undefined) store.tokens.delete(version.token);
    store.versions.delete(id);
  }
  for (const [id, thread] of store.threads)
    if (thread.artifactId === artifact.id) store.threads.delete(id);
  store.states.delete(artifact.id);
  store.artifacts.delete(artifact.id);
  if (board === undefined) return;
  const index = applyBoardOps(structuredClone(board.index), [
    { op: "removeFrame", artifactId: artifact.id },
  ]);
  commitIndex(store, board, index);
  emitChange(store, board.id, "artifact.deleted", artifact.id);
}
