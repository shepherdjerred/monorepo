import type { Prisma } from "#generated/prisma/client.ts";
import type { EventView } from "#shared/pagination-procedures.ts";
import type { Tx } from "#infrastructure/database.ts";
import {
  decodeSeqCursor,
  encodeSeqCursor,
  paginateSlice,
  type CursorPage,
} from "./cursor.ts";
import { ArtifactsError } from "./errors.ts";
import type { Deps } from "./types.ts";
import { iso } from "./views.ts";

export type EventInput = {
  boardId: string | null;
  kind: string;
  entityId: string;
  actorId: string;
  requestId: string;
  payload?: Prisma.InputJsonObject;
};

/**
 * Appends to the change log; the `AFTER INSERT` trigger notifies listeners
 * when the surrounding transaction commits. Payloads hold ids and numbers
 * only: never a content token, comment body or path.
 */
export async function recordEvents(tx: Tx, events: EventInput[]) {
  if (events.length === 0) return;
  await tx.event.createMany({
    data: events.map((event) => ({
      boardId: event.boardId,
      kind: event.kind,
      entityId: event.entityId,
      actorId: event.actorId,
      requestId: event.requestId,
      payload: event.payload ?? {},
    })),
  });
}

export function createEvents(deps: Deps) {
  const { db } = deps;
  return {
    async list(input: {
      board?: string | undefined;
      kind?: string | undefined;
      limit: number;
      cursor?: string | undefined;
    }): Promise<CursorPage<EventView>> {
      let boardId: string | undefined;
      if (input.board !== undefined) {
        const board = await db.board.findUnique({
          where: { slug: input.board },
          select: { id: true },
        });
        if (board === null)
          throw new ArtifactsError("NOT_FOUND", "Board not found");
        boardId = board.id;
      }
      const beforeSeq =
        input.cursor === undefined ? undefined : decodeSeqCursor(input.cursor);
      const rows = await db.event.findMany({
        where: {
          ...(boardId === undefined ? {} : { boardId }),
          ...(input.kind === undefined ? {} : { kind: input.kind }),
          ...(beforeSeq === undefined ? {} : { seq: { lt: beforeSeq } }),
        },
        include: { actor: true },
        orderBy: { seq: "desc" },
        take: input.limit + 1,
      });
      const page = paginateSlice(rows, input.limit, (row) =>
        encodeSeqCursor(row.seq),
      );
      return {
        items: page.items.map((row) => ({
          seq: Number(row.seq),
          boardId: row.boardId,
          kind: row.kind,
          entityId: row.entityId,
          actor: {
            key: row.actor.key,
            kind: row.actor.kind,
            name: row.actor.name,
          },
          requestId: row.requestId,
          occurredAt: iso(row.occurredAt),
        })),
        nextCursor: page.nextCursor,
      };
    },
  };
}
