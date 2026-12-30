import type { Prisma } from "#generated/prisma/client.ts";
import type {
  ArtifactSummary,
  BoardSummary,
  ThreadView,
} from "#shared/procedures.ts";
import {
  createdAtCursorWhere,
  decodeTimeCursor,
  encodeTimeCursor,
  lastActivityCursorWhere,
  paginateSlice,
  type CursorPage,
} from "./cursor.ts";
import { THREAD_INCLUDE, presentThread } from "./thread-view.ts";
import type { Deps } from "./types.ts";
import {
  ARTIFACT_INCLUDE,
  boardOwners,
  boardStats,
  openThreadCounts,
  presentArtifact,
  presentBoard,
} from "./views.ts";

export async function listBoardsPage(
  deps: Deps,
  input: {
    state: "active" | "archived" | "kept" | "all";
    limit: number;
    cursor?: string | undefined;
  },
): Promise<CursorPage<BoardSummary>> {
  const { db } = deps;
  const decoded =
    input.cursor === undefined ? undefined : decodeTimeCursor(input.cursor);
  const stateWhere =
    input.state === "active"
      ? { archivedAt: null }
      : input.state === "archived"
        ? { archivedAt: { not: null } }
        : input.state === "kept"
          ? { keep: true }
          : {};
  const boards = await db.board.findMany({
    where: {
      ...stateWhere,
      ...(decoded === undefined
        ? {}
        : { AND: [lastActivityCursorWhere(decoded)] }),
    },
    orderBy: [{ lastActivityAt: "desc" }, { id: "desc" }],
    take: input.limit + 1,
  });
  const page = paginateSlice(boards, input.limit, (board) =>
    encodeTimeCursor(board.lastActivityAt, board.id),
  );
  const ids = page.items.map((board) => board.id);
  const [stats, owners] = await Promise.all([
    boardStats(db, ids),
    boardOwners(db, ids, deps.agents),
  ]);
  return {
    items: await Promise.all(
      page.items.map((board) =>
        presentBoard(
          deps,
          board,
          stats.get(board.id),
          owners.get(board.id) ?? null,
        ),
      ),
    ),
    nextCursor: page.nextCursor,
  };
}

export async function listArtifactsPage(
  deps: Deps,
  input: {
    board?: string | undefined;
    ownerKey?: string | undefined;
    limit: number;
    cursor?: string | undefined;
  },
): Promise<CursorPage<ArtifactSummary>> {
  const { db } = deps;
  const decoded =
    input.cursor === undefined ? undefined : decodeTimeCursor(input.cursor);
  const artifacts = await db.artifact.findMany({
    where: {
      deletedAt: null,
      ...(input.board === undefined ? {} : { board: { slug: input.board } }),
      ...(input.ownerKey === undefined ? {} : { ownerKey: input.ownerKey }),
      ...(decoded === undefined
        ? {}
        : { AND: [createdAtCursorWhere(decoded, "desc")] }),
    },
    include: ARTIFACT_INCLUDE,
    orderBy: [{ createdAt: "desc" }, { id: "desc" }],
    take: input.limit + 1,
  });
  const page = paginateSlice(artifacts, input.limit, (artifact) =>
    encodeTimeCursor(artifact.createdAt, artifact.id),
  );
  const threads = await openThreadCounts(
    db,
    page.items.map((a) => a.id),
  );
  return {
    items: page.items.map((artifact) =>
      presentArtifact(artifact, threads.get(artifact.id) ?? 0),
    ),
    nextCursor: page.nextCursor,
  };
}

export async function listThreadsPage(
  deps: Deps,
  input: {
    board?: string | undefined;
    artifactId?: string | undefined;
    state?: "open" | "resolved" | undefined;
    limit: number;
    cursor?: string | undefined;
  },
): Promise<CursorPage<ThreadView>> {
  const { db } = deps;
  const decoded =
    input.cursor === undefined ? undefined : decodeTimeCursor(input.cursor);
  const where: Prisma.ThreadWhereInput = {};
  if (input.board !== undefined) where.board = { slug: input.board };
  if (input.artifactId !== undefined) where.artifactId = input.artifactId;
  if (input.state !== undefined) where.state = input.state;
  if (decoded !== undefined) where.AND = [createdAtCursorWhere(decoded, "asc")];
  const [rows, settle] = await Promise.all([
    db.thread.findMany({
      where,
      include: THREAD_INCLUDE,
      orderBy: [{ createdAt: "asc" }, { id: "asc" }],
      take: input.limit + 1,
    }),
    deps.settings.value("feedbackSettleSeconds"),
  ]);
  const page = paginateSlice(rows, input.limit, (row) =>
    encodeTimeCursor(row.createdAt, row.id),
  );
  const now = deps.now();
  return {
    items: page.items.map((row) => presentThread(row, settle, now)),
    nextCursor: page.nextCursor,
  };
}
