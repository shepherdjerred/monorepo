import { describe, expect, it, vi } from "vitest";
import { Prisma, type PrismaClient } from "#generated/prisma/client.ts";
import { createPrismaAgentsRepository } from "#infrastructure/prisma-repository.ts";
import {
  DEFAULT_WRITE_CONFLICT_MAX_RETRIES,
  computeWriteConflictBackoffMs,
  createAgentsDatabase,
  isRetryableTransactionError,
  retryAgentWriteConflict,
} from "#infrastructure/prisma-transaction.ts";

const T0 = new Date("2026-12-22T12:00:00.000Z");
const UNUSED_DB_URL = "postgres://postgres@127.0.0.1:1/x";

function stubMethod(target: object, key: string, impl: unknown): void {
  Reflect.set(target, key, impl);
}

function makeKnownError(
  code: string,
  message = `error ${code}`,
  meta?: Record<string, unknown>,
) {
  return new Prisma.PrismaClientKnownRequestError(message, {
    code,
    clientVersion: "test",
    ...(meta === undefined ? {} : { meta }),
  });
}

function makeAgentRow(overrides: {
  readonly id: string;
  readonly key: string;
  readonly herdrCoreId?: string | null;
  readonly hcTerminal?: string | null;
  readonly lastHeartbeatAt?: Date;
}) {
  return {
    id: overrides.id,
    key: overrides.key,
    kind: "agent",
    name: overrides.key,
    initiator: "human",
    parentKey: null,
    launchId: null,
    hostname: null,
    machineId: null,
    platform: null,
    harness: null,
    harnessVersion: null,
    executable: null,
    model: null,
    effort: null,
    sessionId: null,
    sessionFile: null,
    sessionLink: null,
    brimSessionId: null,
    costProvenance: null,
    herdrCoreId: overrides.herdrCoreId ?? null,
    hcTerminal: overrides.hcTerminal ?? null,
    hcAddress: null,
    herdrSpace: null,
    herdrSpaceName: null,
    herdrTab: null,
    herdrTabName: null,
    herdrPane: null,
    status: "active",
    terminalState: null,
    startedAt: T0,
    lastHeartbeatAt: overrides.lastHeartbeatAt ?? T0,
    lastActivityAt: T0,
    endedAt: null,
    exitReason: null,
    seenCount: 1,
    firstMetadata: {},
    metadata: {},
    createdAt: T0,
    updatedAt: T0,
  };
}

function createMockedTransactionClient() {
  const prisma: PrismaClient = createAgentsDatabase(UNUSED_DB_URL);
  const tx: PrismaClient = createAgentsDatabase(UNUSED_DB_URL);
  const transaction = vi.fn(
    (fn: (client: Prisma.TransactionClient) => Promise<unknown>) => fn(tx),
  );
  stubMethod(prisma, "$transaction", transaction);
  return { prisma, tx, transaction };
}

function installDefaultTxStubs(
  tx: PrismaClient,
  row: ReturnType<typeof makeAgentRow>,
): void {
  stubMethod(
    tx.agent,
    "findUnique",
    vi.fn(async () => row),
  );
  stubMethod(
    tx.agent,
    "findFirst",
    vi.fn(async () => row),
  );
  stubMethod(
    tx.agent,
    "findMany",
    vi.fn(async () => []),
  );
  stubMethod(
    tx.agent,
    "update",
    vi.fn(async () => ({ ...row, status: "ended", endedAt: T0 })),
  );
  stubMethod(
    tx.agent,
    "updateManyAndReturn",
    vi.fn(async () => [row]),
  );
  stubMethod(
    tx.agentSnapshot,
    "create",
    vi.fn(async () => ({})),
  );
  stubMethod(
    tx.agentLink,
    "findUnique",
    vi.fn(async () => null),
  );
  stubMethod(
    tx.agentLink,
    "upsert",
    vi.fn(async () => ({
      id: "00000000-0000-4000-8000-000000000011",
      agentId: row.id,
      kind: "pr",
      role: "authored",
      refId: "1",
      title: null,
      url: null,
      status: null,
      viaLinkId: null,
      metadata: {},
      createdAt: T0,
      updatedAt: T0,
    })),
  );
  stubMethod(
    tx.agentWorktree,
    "findUnique",
    vi.fn(async () => null),
  );
  stubMethod(
    tx.agentWorktree,
    "upsert",
    vi.fn(async () => ({
      id: "00000000-0000-4000-8000-000000000012",
      agentId: row.id,
      hostname: "macbook",
      machineId: "m1",
      path: "/tmp/wt",
      repo: null,
      branch: null,
      headSha: null,
      dirty: false,
      createdByAgent: false,
      isHerdrPool: false,
      status: "active",
      firstSeenAt: T0,
      lastSeenAt: T0,
      removedAt: null,
    })),
  );
  stubMethod(
    tx.agentPlan,
    "findUnique",
    vi.fn(async () => null),
  );
  stubMethod(
    tx.agentPlan,
    "upsert",
    vi.fn(async () => ({
      id: "00000000-0000-4000-8000-000000000013",
      agentId: row.id,
      title: "Plan",
      sourcePath: "/tmp/plan.md",
      machineId: null,
      artifactId: null,
      artifactUrl: null,
      s3Key: "plans/v1/m1/plan.md",
      sha256: "a".repeat(64),
      bytes: 10,
      createdAt: T0,
      updatedAt: T0,
    })),
  );
  stubMethod(
    tx.herdrPriority,
    "findUnique",
    vi.fn(async () => null),
  );
  stubMethod(
    tx.herdrPriority,
    "upsert",
    vi.fn(async () => ({})),
  );
  stubMethod(
    tx.herdrPriority,
    "updateMany",
    vi.fn(async () => ({ count: 0 })),
  );
}

describe("retryAgentWriteConflict", () => {
  it("computes bounded jittered exponential backoff in 25-250ms across 4 retries", () => {
    const mins = [1, 2, 3, 4].map((attempt) =>
      computeWriteConflictBackoffMs(attempt, { random: () => 0 }),
    );
    const maxs = [1, 2, 3, 4].map((attempt) =>
      computeWriteConflictBackoffMs(attempt, { random: () => 0.999 }),
    );
    expect(mins).toEqual([25, 50, 100, 125]);
    expect(maxs).toEqual([50, 100, 200, 250]);
  });

  it("retries up to 4 times with backoff on P2034 and succeeds on the 5th attempt", async () => {
    const conflict = makeKnownError("P2034", "write conflict");
    const delays: number[] = [];
    const prisma = createAgentsDatabase(UNUSED_DB_URL);
    const transaction = vi
      .spyOn(prisma, "$transaction")
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict)
      .mockRejectedValueOnce(conflict)
      .mockResolvedValueOnce("ok");

    const result = await retryAgentWriteConflict(prisma, async () => "ok", {
      random: () => 0.5,
      sleep: async (ms) => {
        delays.push(ms);
      },
    });

    expect(result).toBe("ok");
    expect(transaction).toHaveBeenCalledTimes(
      DEFAULT_WRITE_CONFLICT_MAX_RETRIES + 1,
    );
    expect(delays).toHaveLength(DEFAULT_WRITE_CONFLICT_MAX_RETRIES);
    for (const delay of delays) {
      expect(delay).toBeGreaterThanOrEqual(25);
      expect(delay).toBeLessThanOrEqual(250);
    }
  });

  it("throws P2034 after exhausting all 4 retries", async () => {
    const conflict = makeKnownError("P2034", "deadlock");
    const delays: number[] = [];
    const prisma = createAgentsDatabase(UNUSED_DB_URL);
    const transaction = vi
      .spyOn(prisma, "$transaction")
      .mockRejectedValue(conflict);

    await expect(
      retryAgentWriteConflict(prisma, async () => "never", {
        random: () => 0,
        sleep: async (ms) => {
          delays.push(ms);
        },
      }),
    ).rejects.toBe(conflict);

    expect(transaction).toHaveBeenCalledTimes(5);
    expect(delays).toEqual([25, 50, 100, 125]);
  });

  it("does not retry non-P2034 errors", async () => {
    const expired = makeKnownError("P2028", "transaction expired");
    const delays: number[] = [];
    const sleep = vi.fn(async (ms: number) => {
      delays.push(ms);
    });
    const prisma = createAgentsDatabase(UNUSED_DB_URL);
    const transaction = vi
      .spyOn(prisma, "$transaction")
      .mockRejectedValueOnce(expired);

    await expect(
      retryAgentWriteConflict(prisma, async () => "never", { sleep }),
    ).rejects.toBe(expired);

    expect(transaction).toHaveBeenCalledTimes(1);
    expect(sleep).not.toHaveBeenCalled();
    expect(delays).toEqual([]);
  });

  it("retries transient PostgreSQL 25006 read_only_sql_transaction errors during failover", async () => {
    const adapterReadOnly = makeKnownError(
      "P2039",
      "Database error. Code: `25006`. Message: `cannot execute INSERT in a read-only transaction`",
      {
        driverAdapterError: {
          cause: {
            kind: "postgres",
            originalCode: "25006",
            code: "25006",
            originalMessage: "cannot execute INSERT in a read-only transaction",
          },
        },
      },
    );
    const rawReadOnly = makeKnownError("P2010", "Raw query failed", {
      code: "25006",
    });
    const pgReadOnly = Object.assign(
      new Error("cannot execute UPDATE in a read-only transaction"),
      { code: "25006" },
    );
    const unknownReadOnly = new Prisma.PrismaClientUnknownRequestError(
      "ERROR: cannot execute DELETE in a read-only transaction",
      { clientVersion: "test" },
    );

    const delays: number[] = [];
    const prisma = createAgentsDatabase(UNUSED_DB_URL);
    const transaction = vi
      .spyOn(prisma, "$transaction")
      .mockRejectedValueOnce(adapterReadOnly)
      .mockRejectedValueOnce(rawReadOnly)
      .mockRejectedValueOnce(pgReadOnly)
      .mockRejectedValueOnce(unknownReadOnly)
      .mockResolvedValueOnce("recovered");

    const result = await retryAgentWriteConflict(
      prisma,
      async () => "recovered",
      {
        random: () => 0,
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );

    expect(result).toBe("recovered");
    expect(transaction).toHaveBeenCalledTimes(5);
    expect(delays).toEqual([25, 50, 100, 125]);
  });

  it("classifies transient failover/serialization SQLSTATEs and rejects non-transient database errors", () => {
    expect(
      isRetryableTransactionError(
        makeKnownError("P2010", "serialization", {
          driverAdapterError: { cause: { originalCode: "40001" } },
        }),
      ),
    ).toBe(true);
    expect(
      isRetryableTransactionError(
        makeKnownError("P2010", "deadlock", {
          driverAdapterError: { cause: { originalCode: "40P01" } },
        }),
      ),
    ).toBe(true);
    expect(
      isRetryableTransactionError(
        new Error("wrapped", {
          cause: Object.assign(new Error("read-only"), { code: "25006" }),
        }),
      ),
    ).toBe(true);
    expect(
      isRetryableTransactionError(
        makeKnownError("P2039", "unique violation", {
          driverAdapterError: { cause: { originalCode: "23505" } },
        }),
      ),
    ).toBe(false);
    expect(
      isRetryableTransactionError(
        makeKnownError("P2010", "undefined table", { code: "42P01" }),
      ),
    ).toBe(false);
    expect(
      isRetryableTransactionError(makeKnownError("P2002", "unique constraint")),
    ).toBe(false);
  });

  it("exhausts all 4 retries and throws when 25006 persists", async () => {
    const readOnly = makeKnownError("P2039", "read-only transaction", {
      driverAdapterError: { cause: { originalCode: "25006" } },
    });
    const delays: number[] = [];
    const prisma = createAgentsDatabase(UNUSED_DB_URL);
    const transaction = vi
      .spyOn(prisma, "$transaction")
      .mockRejectedValue(readOnly);

    await expect(
      retryAgentWriteConflict(prisma, async () => "never", {
        random: () => 0,
        sleep: async (ms) => {
          delays.push(ms);
        },
      }),
    ).rejects.toBe(readOnly);

    expect(transaction).toHaveBeenCalledTimes(5);
    expect(delays).toEqual([25, 50, 100, 125]);
  });
});

function installOrderedHeartbeatStubs(
  tx: PrismaClient,
  rowsByKey: ReadonlyMap<string, ReturnType<typeof makeAgentRow>>,
  events: string[],
): void {
  stubMethod(
    tx.agent,
    "findUnique",
    vi.fn(async (args: { where: { key?: string } }) => {
      const key = args.where.key ?? "";
      events.push(`agent.findUnique:${key}`);
      return rowsByKey.get(key) ?? null;
    }),
  );
  stubMethod(
    tx.agent,
    "updateManyAndReturn",
    vi.fn(async (args?: { where?: { id?: string } }) => {
      const id = args?.where?.id ?? "";
      const row = [...rowsByKey.values()].find((r) => r.id === id);
      events.push(`agent.update:${row?.key ?? id}`);
      return row === undefined ? [] : [row];
    }),
  );
  stubMethod(
    tx.agent,
    "findMany",
    vi.fn(
      async (args?: {
        where?: { herdrCoreId?: string; hcTerminal?: string };
        orderBy?: { id?: string };
      }) => {
        events.push(
          `agent.findMany:${args?.where?.herdrCoreId ?? ""}/${args?.where?.hcTerminal ?? ""}:orderBy=${args?.orderBy?.id ?? "none"}`,
        );
        return [];
      },
    ),
  );
  stubMethod(
    tx.agentLink,
    "findUnique",
    vi.fn(async () => null),
  );
  stubMethod(
    tx.agentLink,
    "upsert",
    vi.fn(
      async (args: {
        where: {
          agentId_kind_refId_role?: {
            kind: string;
            refId: string;
            role: string;
          };
        };
        create: {
          agentId: string;
          kind: string;
          role?: string;
          refId: string;
        };
      }) => {
        const k = args.where.agentId_kind_refId_role;
        if (k !== undefined) {
          events.push(`link.upsert:${k.kind}:${k.refId}:${k.role}`);
        }
        return {
          id: "00000000-0000-4000-8000-000000000099",
          agentId: args.create.agentId,
          kind: args.create.kind,
          role: args.create.role ?? "related",
          refId: args.create.refId,
          title: null,
          url: null,
          status: null,
          viaLinkId: null,
          metadata: {},
          createdAt: T0,
          updatedAt: T0,
        };
      },
    ),
  );
  stubMethod(
    tx.agentSnapshot,
    "create",
    vi.fn(async () => ({})),
  );
  stubMethod(
    tx.herdrPriority,
    "updateMany",
    vi.fn(
      async (args?: {
        where?: { coreId?: string; terminalId?: string };
        data?: { ended?: boolean };
      }) => {
        const kind = args?.data?.ended === true ? "end" : "backlink";
        events.push(
          `priority.${kind}:${args?.where?.coreId ?? ""}/${args?.where?.terminalId ?? ""}`,
        );
        return { count: 1 };
      },
    ),
  );
}

describe("PrismaAgentsRepository deterministic lock ordering", () => {
  it("sorts entries, links, vanished terminals, and decouples HerdrPriority backlinks after agent writes", async () => {
    const events: string[] = [];
    const rowsByKey = new Map<string, ReturnType<typeof makeAgentRow>>([
      [
        "claude:a",
        makeAgentRow({
          id: "00000000-0000-4000-8000-000000000001",
          key: "claude:a",
          herdrCoreId: "core-b",
          hcTerminal: "t2",
        }),
      ],
      [
        "codex:m",
        makeAgentRow({
          id: "00000000-0000-4000-8000-000000000002",
          key: "codex:m",
          herdrCoreId: "core-a",
          hcTerminal: "t9",
        }),
      ],
      [
        "codex:z",
        makeAgentRow({
          id: "00000000-0000-4000-8000-000000000003",
          key: "codex:z",
          herdrCoreId: "core-a",
          hcTerminal: "t1",
        }),
      ],
    ]);

    const { prisma, tx } = createMockedTransactionClient();
    installOrderedHeartbeatStubs(tx, rowsByKey, events);

    const repo = createPrismaAgentsRepository(prisma);
    await repo.heartbeatBatch(
      {
        entries: [
          {
            agent: {
              key: "codex:z",
              kind: "agent",
              name: "Z",
              metadata: { herdrCoreId: "core-a", hcTerminal: "t1" },
            },
          },
          {
            agent: {
              key: "claude:a",
              kind: "agent",
              name: "A",
              metadata: { herdrCoreId: "core-b", hcTerminal: "t2" },
            },
            links: [
              { kind: "pr", ref: "200", role: "authored" },
              { kind: "alert", ref: "001", role: "related" },
              { kind: "pr", ref: "100", role: "reviewed" },
              { kind: "pr", ref: "100", role: "authored" },
            ],
          },
          {
            agent: {
              key: "codex:m",
              kind: "agent",
              name: "M",
              metadata: { herdrCoreId: "core-a", hcTerminal: "t9" },
            },
          },
        ],
        vanishedTerminals: [
          { herdrCoreId: "core-b", hcTerminal: "t9" },
          { herdrCoreId: "core-a", hcTerminal: "t5" },
        ],
      },
      T0,
    );

    expect(events.filter((e) => e.startsWith("agent.update:"))).toEqual([
      "agent.update:claude:a",
      "agent.update:codex:m",
      "agent.update:codex:z",
    ]);
    expect(events.filter((e) => e.startsWith("link.upsert:"))).toEqual([
      "link.upsert:alert:001:related",
      "link.upsert:pr:100:authored",
      "link.upsert:pr:100:reviewed",
      "link.upsert:pr:200:authored",
    ]);
    expect(events.filter((e) => e.startsWith("agent.findMany:"))).toEqual([
      "agent.findMany:core-a/t5:orderBy=asc",
      "agent.findMany:core-b/t9:orderBy=asc",
    ]);
    expect(events.filter((e) => e.startsWith("priority."))).toEqual([
      "priority.backlink:core-a/t1",
      "priority.end:core-a/t5",
      "priority.backlink:core-a/t9",
      "priority.backlink:core-b/t2",
      "priority.end:core-b/t9",
    ]);

    const firstPriorityIdx = events.findIndex((e) => e.startsWith("priority."));
    const lastAgentOrLinkIdx = events.findLastIndex(
      (e) => e.startsWith("agent.") || e.startsWith("link."),
    );
    expect(firstPriorityIdx).toBeGreaterThan(lastAgentOrLinkIdx);
  });

  it("orders sweepStale candidates by id asc and sorts importHerdrPriorities by (coreId, terminalId)", async () => {
    const priorityUpserts: string[] = [];
    let sweepOrderBy: unknown;

    const { prisma, tx } = createMockedTransactionClient();
    stubMethod(
      tx.agent,
      "findMany",
      vi.fn(async (args?: { orderBy?: unknown }) => {
        sweepOrderBy = args?.orderBy;
        return [];
      }),
    );
    stubMethod(
      tx.agent,
      "findFirst",
      vi.fn(async () => null),
    );
    stubMethod(
      tx.herdrPriority,
      "findUnique",
      vi.fn(async () => null),
    );
    stubMethod(
      tx.herdrPriority,
      "upsert",
      vi.fn(
        async (args: {
          where: {
            coreId_terminalId?: { coreId: string; terminalId: string };
          };
        }) => {
          const k = args.where.coreId_terminalId;
          if (k !== undefined) {
            priorityUpserts.push(`${k.coreId}/${k.terminalId}`);
          }
          return {};
        },
      ),
    );

    const repo = createPrismaAgentsRepository(prisma);
    await repo.sweepStale(300, T0);
    expect(sweepOrderBy).toEqual({ id: "asc" });

    await repo.importHerdrPriorities(
      {
        source: "macbook",
        priorities: [
          { coreId: "macbook", terminalId: "t9", priority: "p1" },
          { coreId: "karpathy", terminalId: "t2", priority: "p0" },
          { coreId: "karpathy", terminalId: "t1", priority: "p2" },
          { coreId: "macbook", terminalId: "t1", priority: "p0" },
        ],
      },
      T0,
    );
    expect(priorityUpserts).toEqual([
      "karpathy/t1",
      "karpathy/t2",
      "macbook/t1",
      "macbook/t9",
    ]);
  });
});

describe("PrismaAgentsRepository P2034 retry coverage", () => {
  it("wraps all 9 transaction sites with P2034 retry", async () => {
    vi.useFakeTimers();
    try {
      const conflict = makeKnownError("P2034", "write conflict");
      const row = makeAgentRow({
        id: "00000000-0000-4000-8000-000000000010",
        key: "codex:retry-all",
      });
      const { prisma, tx, transaction } = createMockedTransactionClient();
      installDefaultTxStubs(tx, row);

      const repo = createPrismaAgentsRepository(prisma);
      const sites: readonly {
        readonly name: string;
        readonly run: () => Promise<unknown>;
      }[] = [
        {
          name: "registerAgent",
          run: () =>
            repo.registerAgent(
              { agent: { key: row.key, kind: "agent", name: "R" } },
              T0,
            ),
        },
        {
          name: "heartbeatBatch",
          run: () => repo.heartbeatBatch({ entries: [] }, T0),
        },
        {
          name: "endAgent",
          run: () => repo.endAgent({ agentKey: row.key }, T0),
        },
        {
          name: "sweepStale",
          run: () => repo.sweepStale(300, T0),
        },
        {
          name: "upsertLinks",
          run: () =>
            repo.upsertLinks(
              { agentKey: row.key, links: [{ kind: "pr", ref: "1" }] },
              T0,
            ),
        },
        {
          name: "reportWorktree",
          run: () =>
            repo.reportWorktree(
              { machineId: "m1", path: "/tmp/wt", agentKey: row.key },
              T0,
            ),
        },
        {
          name: "upsertPlan",
          run: () =>
            repo.upsertPlan(
              {
                agentKey: row.key,
                title: "Plan",
                sourcePath: "/tmp/plan.md",
                s3Key: "plans/v1/m1/plan.md",
                sha256: "a".repeat(64),
                bytes: 10,
              },
              T0,
            ),
        },
        {
          name: "applyHerdrPriorityDecision (put)",
          run: () =>
            repo.putHerdrPriority("macbook", "t1", { priority: "p1" }, T0),
        },
        {
          name: "importHerdrPriorities",
          run: () =>
            repo.importHerdrPriorities(
              {
                source: "macbook",
                priorities: [
                  { coreId: "macbook", terminalId: "t1", priority: "p1" },
                ],
              },
              T0,
            ),
        },
      ];

      for (const site of sites) {
        transaction.mockClear();
        transaction.mockRejectedValueOnce(conflict);
        const pending = site.run();
        await vi.runAllTimersAsync();
        await expect(pending, site.name).resolves.toBeDefined();
        expect(transaction, site.name).toHaveBeenCalledTimes(2);
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
