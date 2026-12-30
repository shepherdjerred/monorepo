import { describe, expect, it } from "vitest";
import { z } from "zod";
import { behaviorConfig } from "#infrastructure/config.ts";
import { createDatabase, type Database } from "#infrastructure/database.ts";
import { createMetrics } from "#infrastructure/metrics.ts";
import { memoryObjectStore } from "#testing/memory-object-store.ts";
import {
  createdAtCursorWhere,
  decodeSeqCursor,
  decodeTimeCursor,
  encodeSeqCursor,
  encodeTimeCursor,
  lastActivityCursorWhere,
  paginateSlice,
} from "./cursor.ts";
import { ArtifactsError } from "./errors.ts";
import { createEvents } from "./events.ts";
import {
  listArtifactsPage,
  listBoardsPage,
  listThreadsPage,
} from "./list-pages.ts";
import { createTokenCache } from "./token-cache.ts";
import type { Deps } from "./types.ts";

const ID_A = "00000000-0000-4000-8000-000000000001";
const ID_B = "00000000-0000-4000-8000-000000000002";
const ID_C = "00000000-0000-4000-8000-000000000003";
const ID_D = "00000000-0000-4000-8000-000000000004";
const ID_NEW = "00000000-0000-4000-8000-000000000099";

const T1 = new Date("2026-01-01T00:00:01.000Z");
const T2 = new Date("2026-01-01T00:00:02.000Z");
const T3 = new Date("2026-01-01T00:00:03.000Z");

const DateCmpSchema = z.object({
  lt: z.date().optional(),
  gt: z.date().optional(),
});
const IdCmpSchema = z.object({
  lt: z.string().optional(),
  gt: z.string().optional(),
});
const KeysetClauseSchema = z.object({
  OR: z.tuple([
    z.record(z.string(), DateCmpSchema),
    z.object({ id: IdCmpSchema }).catchall(z.unknown()),
  ]),
});

function matchesKeyset(input: {
  at: Date;
  id: string;
  andClauses: unknown;
  field: "lastActivityAt" | "createdAt";
  direction: "desc" | "asc";
}): boolean {
  if (!Array.isArray(input.andClauses) || input.andClauses.length === 0)
    return true;
  const parsed = KeysetClauseSchema.safeParse(input.andClauses[0]);
  if (!parsed.success) return true;
  const [timeBranch, tieBranch] = parsed.data.OR;
  const bound =
    input.direction === "desc"
      ? timeBranch[input.field]?.lt
      : timeBranch[input.field]?.gt;
  const idBound =
    input.direction === "desc" ? tieBranch.id.lt : tieBranch.id.gt;
  if (bound === undefined || idBound === undefined) return true;
  if (input.direction === "desc") {
    return (
      input.at.getTime() < bound.getTime() ||
      (input.at.getTime() === bound.getTime() && input.id < idBound)
    );
  }
  return (
    input.at.getTime() > bound.getTime() ||
    (input.at.getTime() === bound.getTime() && input.id > idBound)
  );
}

function queryTimeRows<T extends { id: string }>(
  rows: readonly T[],
  options: {
    timeOf: (row: T) => Date;
    field: "lastActivityAt" | "createdAt";
    direction: "desc" | "asc";
    where: { AND?: unknown };
    take: number;
  },
): Promise<T[]> {
  const dir = options.direction === "desc" ? -1 : 1;
  return Promise.resolve(
    rows
      .filter((row) =>
        matchesKeyset({
          at: options.timeOf(row),
          id: row.id,
          andClauses: options.where.AND,
          field: options.field,
          direction: options.direction,
        }),
      )
      .toSorted(
        (a, b) =>
          dir * (options.timeOf(a).getTime() - options.timeOf(b).getTime()) ||
          dir * a.id.localeCompare(b.id),
      )
      .slice(0, options.take),
  );
}

function proxyDatabase(overrides: Record<string, unknown>): Database {
  const base = createDatabase("postgres://unused:unused@127.0.0.1:1/unused");
  return new Proxy(base, {
    get(target, prop, receiver) {
      if (typeof prop === "string" && prop in overrides) {
        return overrides[prop];
      }
      return Reflect.get(target, prop, receiver);
    },
  });
}

function fakeDeps(overrides: Record<string, unknown>): Deps {
  return {
    db: proxyDatabase(overrides),
    store: memoryObjectStore(),
    origins: { app: "https://app.test", content: "https://content.test" },
    settings: behaviorConfig("test", {
      flagValues: {
        "artifacts-board-idle-days": 30,
        "artifacts-archive-grace-days": 7,
        "artifacts-feedback-settle-seconds": 5,
      },
    }),
    tokens: createTokenCache(),
    metrics: createMetrics(),
    now: () => T3,
  };
}

describe("cursor encoding and slicing", () => {
  it("round-trips time cursors and rejects malformed input", () => {
    const token = encodeTimeCursor(T2, ID_B);
    expect(decodeTimeCursor(token)).toEqual({ at: T2, id: ID_B });

    for (const bad of [
      "not-base64!!!",
      Buffer.from("{}", "utf8").toString("base64url"),
      Buffer.from(JSON.stringify({ t: "bad-date", i: ID_A }), "utf8").toString(
        "base64url",
      ),
      Buffer.from(
        JSON.stringify({ t: T1.toISOString(), i: "not-a-uuid" }),
        "utf8",
      ).toString("base64url"),
    ]) {
      expect(() => decodeTimeCursor(bad)).toThrow(ArtifactsError);
    }
  });

  it("round-trips sequence cursors and rejects non-positive or malformed input", () => {
    const token = encodeSeqCursor(9_007_199_254_740_993n);
    expect(decodeSeqCursor(token)).toBe(9_007_199_254_740_993n);

    for (const bad of [
      "bad",
      Buffer.from(JSON.stringify({ s: "0" }), "utf8").toString("base64url"),
      Buffer.from(JSON.stringify({ s: "-5" }), "utf8").toString("base64url"),
      Buffer.from(JSON.stringify({ s: "abc" }), "utf8").toString("base64url"),
    ]) {
      expect(() => decodeSeqCursor(bad)).toThrow(ArtifactsError);
    }
  });

  it("slices limit + 1 rows accurately across empty, exact, and overflow pages", () => {
    expect(paginateSlice([], 2, (x: string) => x)).toEqual({
      items: [],
      nextCursor: null,
    });
    expect(paginateSlice(["a", "b"], 2, (x) => `c:${x}`)).toEqual({
      items: ["a", "b"],
      nextCursor: null,
    });
    expect(paginateSlice(["a", "b", "c"], 2, (x) => `c:${x}`)).toEqual({
      items: ["a", "b"],
      nextCursor: "c:b",
    });
  });

  it("builds strict keyset filters for descending and ascending timestamps", () => {
    expect(lastActivityCursorWhere({ at: T2, id: ID_B })).toEqual({
      OR: [
        { lastActivityAt: { lt: T2 } },
        { lastActivityAt: T2, id: { lt: ID_B } },
      ],
    });
    expect(createdAtCursorWhere({ at: T2, id: ID_B }, "desc")).toEqual({
      OR: [{ createdAt: { lt: T2 } }, { createdAt: T2, id: { lt: ID_B } }],
    });
    expect(createdAtCursorWhere({ at: T2, id: ID_B }, "asc")).toEqual({
      OR: [{ createdAt: { gt: T2 } }, { createdAt: T2, id: { gt: ID_B } }],
    });
  });
});

describe("board and artifact cursor pagination", () => {
  it("paginates boards with identical timestamps and concurrent head inserts without duplicates or skips", async () => {
    const baseBoard = {
      description: "",
      index: { schema: 1, frames: [], notes: [], groups: [] },
      revision: 1,
      keep: false,
      archivedAt: null,
      expiredAt: null,
    };
    const rows = [
      {
        ...baseBoard,
        id: ID_C,
        slug: "board-c",
        title: "C",
        createdAt: T2,
        lastActivityAt: T2,
      },
      {
        ...baseBoard,
        id: ID_B,
        slug: "board-b",
        title: "B",
        createdAt: T2,
        lastActivityAt: T2,
      },
      {
        ...baseBoard,
        id: ID_A,
        slug: "board-a",
        title: "A",
        createdAt: T1,
        lastActivityAt: T1,
      },
    ];
    const deps = fakeDeps({
      board: {
        findMany: ({
          where,
          take,
        }: {
          where: { AND?: unknown };
          take: number;
        }) =>
          queryTimeRows(rows, {
            timeOf: (row) => row.lastActivityAt,
            field: "lastActivityAt",
            direction: "desc",
            where,
            take,
          }),
      },
      $queryRaw: () => Promise.resolve([]),
    });

    const page1 = await listBoardsPage(deps, { state: "all", limit: 2 });
    expect(page1.items.map((b) => b.id)).toEqual([ID_C, ID_B]);
    expect(page1.nextCursor).not.toBeNull();

    // Concurrent insert at the head must not shift page 2.
    rows.unshift({
      ...baseBoard,
      id: ID_NEW,
      slug: "board-new",
      title: "New",
      createdAt: T3,
      lastActivityAt: T3,
    });
    const page2 = await listBoardsPage(deps, {
      state: "all",
      limit: 2,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items.map((b) => b.id)).toEqual([ID_A]);
    expect(page2.nextCursor).toBeNull();
  });

  it("paginates artifacts with tie-breaking and rejects malformed cursors", async () => {
    const baseArtifact = {
      boardId: ID_A,
      kind: "markdown" as const,
      ownerKey: "host:wt",
      deletedAt: null,
      board: { slug: "demo", title: "Demo" },
      currentVersion: null,
      _count: { versions: 1 },
    };
    const rows = [
      { ...baseArtifact, id: ID_D, title: "D", createdAt: T2 },
      { ...baseArtifact, id: ID_C, title: "C", createdAt: T2 },
      { ...baseArtifact, id: ID_B, title: "B", createdAt: T1 },
    ];
    const deps = fakeDeps({
      artifact: {
        findMany: ({
          where,
          take,
        }: {
          where: { AND?: unknown };
          take: number;
        }) =>
          queryTimeRows(rows, {
            timeOf: (row) => row.createdAt,
            field: "createdAt",
            direction: "desc",
            where,
            take,
          }),
      },
      thread: { groupBy: () => Promise.resolve([]) },
    });

    const page1 = await listArtifactsPage(deps, { limit: 1 });
    expect(page1.items.map((a) => a.id)).toEqual([ID_D]);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await listArtifactsPage(deps, {
      limit: 2,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items.map((a) => a.id)).toEqual([ID_C, ID_B]);
    expect(page2.nextCursor).toBeNull();

    await expect(
      listArtifactsPage(deps, { limit: 2, cursor: "corrupt" }),
    ).rejects.toThrow(ArtifactsError);
  });
});

describe("thread and event history cursor pagination", () => {
  it("paginates threads in ascending chronological order with id tie-breaking", async () => {
    const baseThread = {
      boardId: ID_D,
      artifactId: null,
      versionId: null,
      version: null,
      state: "open" as const,
      resolvedAt: null,
      comments: [],
    };
    const rows = [
      {
        ...baseThread,
        id: ID_A,
        anchor: { type: "board", page: 0, x: 0, y: 0 },
        createdAt: T1,
      },
      {
        ...baseThread,
        id: ID_B,
        anchor: { type: "board", page: 0, x: 1, y: 1 },
        createdAt: T1,
      },
      {
        ...baseThread,
        id: ID_C,
        anchor: { type: "board", page: 0, x: 2, y: 2 },
        createdAt: T2,
      },
    ];
    const deps = fakeDeps({
      thread: {
        findMany: ({
          where,
          take,
        }: {
          where: { AND?: unknown };
          take: number;
        }) =>
          queryTimeRows(rows, {
            timeOf: (row) => row.createdAt,
            field: "createdAt",
            direction: "asc",
            where,
            take,
          }),
      },
    });

    const page1 = await listThreadsPage(deps, { limit: 1 });
    expect(page1.items.map((t) => t.id)).toEqual([ID_A]);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = await listThreadsPage(deps, {
      limit: 2,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items.map((t) => t.id)).toEqual([ID_B, ID_C]);
    expect(page2.nextCursor).toBeNull();
  });

  it("paginates event history newest-first by seq and scopes to board slug", async () => {
    const actor = {
      key: "human:jerred",
      kind: "human" as const,
      name: "Jerred",
    };
    const eventsData = [
      {
        seq: 10n,
        boardId: ID_A,
        kind: "board.created",
        entityId: ID_A,
        actor,
        requestId: "req-1",
        occurredAt: T1,
      },
      {
        seq: 11n,
        boardId: ID_B,
        kind: "board.created",
        entityId: ID_B,
        actor,
        requestId: "req-2",
        occurredAt: T2,
      },
      {
        seq: 12n,
        boardId: ID_A,
        kind: "comment.created",
        entityId: ID_C,
        actor,
        requestId: "req-3",
        occurredAt: T2,
      },
      {
        seq: 13n,
        boardId: ID_A,
        kind: "thread.resolved",
        entityId: ID_D,
        actor,
        requestId: "req-4",
        occurredAt: T3,
      },
    ];
    const events = createEvents(
      fakeDeps({
        board: {
          findUnique: ({ where }: { where: { slug: string } }) =>
            Promise.resolve(where.slug === "alpha" ? { id: ID_A } : null),
        },
        event: {
          findMany: ({
            where,
            take,
          }: {
            where: { boardId?: string; kind?: string; seq?: { lt: bigint } };
            take: number;
          }) =>
            Promise.resolve(
              eventsData
                .filter(
                  (row) =>
                    (where.boardId === undefined ||
                      row.boardId === where.boardId) &&
                    (where.kind === undefined || row.kind === where.kind) &&
                    (where.seq === undefined || row.seq < where.seq.lt),
                )
                .toSorted((a, b) =>
                  a.seq > b.seq ? -1 : a.seq < b.seq ? 1 : 0,
                )
                .slice(0, take),
            ),
        },
      }),
    );

    const page1 = await events.list({ board: "alpha", limit: 2 });
    expect(page1.items.map((e) => e.seq)).toEqual([13, 12]);
    expect(page1.nextCursor).not.toBeNull();

    // Concurrent newer event inserted before page 2 is fetched.
    eventsData.push({
      seq: 14n,
      boardId: ID_A,
      kind: "board.changed",
      entityId: ID_A,
      actor,
      requestId: "req-5",
      occurredAt: T3,
    });

    const page2 = await events.list({
      board: "alpha",
      limit: 2,
      cursor: page1.nextCursor ?? undefined,
    });
    expect(page2.items.map((e) => e.seq)).toEqual([10]);
    expect(page2.nextCursor).toBeNull();

    await expect(events.list({ board: "missing", limit: 10 })).rejects.toThrow(
      ArtifactsError,
    );
  });
});
