import type { Prisma, PrismaClient } from "#generated/prisma/client.ts";
import { createConcurrencyLimiter } from "@shepherdjerred/test-engine/concurrency-limiter.ts";
import { cancellableRead } from "./cancellable-read.ts";
import {
  queryFlakyCases,
  queryFlakyTests,
  querySlowestTests,
  type FlakyCases,
} from "./cases.ts";
import type {
  WorkspaceAggregateStat,
  WorkspaceLatestClassAggregate,
} from "@shepherdjerred/test-engine/store/repository-workspaces.ts";
import {
  queryExecutionCount,
  queryFlakyCasesByWorkspace,
  queryWorkspaceLatestClasses,
  queryWorkspaceStats,
} from "@shepherdjerred/test-engine/store/repository-prisma-queries.ts";
import {
  DEFAULT_LIMIT,
  windowCutoff,
  type ListTestsParams,
} from "@shepherdjerred/test-engine/store/repository.ts";
import { SharedRead } from "./shared-read.ts";
import type {
  FlakyTestRow,
  SlowestTestRow,
  TriggerKind,
  WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import type { OverviewExecutionStats } from "@shepherdjerred/test-engine/shared/execution-stats.ts";

function testsKey(params: ListTestsParams): string {
  const { windowDays, workspace, runner, limit } = params;
  return JSON.stringify([windowDays, workspace, runner, limit]);
}

/**
 * Reads over every stored execution in a window, shared and cancellable.
 *
 * They run one at a time. Each scan can use the database's whole CPU, so
 * running several together finishes none of them sooner, pushes them all toward
 * the statement timeout, and slows the quick queries and CI ingest beside them.
 */
export class ExecutionReads {
  private readonly prisma: PrismaClient;
  private readonly now: () => Date;
  private readonly inTurn = createConcurrencyLimiter(1);
  private readonly statReads = new SharedRead<OverviewExecutionStats>();
  private readonly flakyCaseReads = new SharedRead<FlakyCases>();
  private readonly flakyTestReads = new SharedRead<FlakyTestRow[]>();
  private readonly slowestTestReads = new SharedRead<SlowestTestRow[]>();

  constructor(prisma: PrismaClient, now: () => Date) {
    this.prisma = prisma;
    this.now = now;
  }

  private scan<T>(
    signal: AbortSignal,
    read: (tx: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    return this.inTurn(() => cancellableRead(this.prisma, signal, read));
  }

  /** The Overview count, the flaky list and Workspaces share this scan. */
  flakyCases(
    windowDays: WindowDays,
    trigger: TriggerKind | undefined,
    signal: AbortSignal | undefined,
  ): Promise<FlakyCases> {
    const cutoff = windowCutoff(windowDays, this.now());
    return this.flakyCaseReads.run(
      JSON.stringify([windowDays, trigger]),
      signal,
      (shared) =>
        this.scan(shared, (tx) => queryFlakyCases(tx, cutoff, trigger)),
    );
  }

  stats(
    windowDays: WindowDays,
    trigger: TriggerKind | undefined,
    signal: AbortSignal | undefined,
  ): Promise<OverviewExecutionStats> {
    const cutoff = windowCutoff(windowDays, this.now());
    return this.statReads.run(
      JSON.stringify([windowDays, trigger]),
      signal,
      async (shared) => {
        const [totalExecutions, flakyCases] = await Promise.all([
          this.scan(shared, (tx) => queryExecutionCount(tx, cutoff, trigger)),
          this.flakyCases(windowDays, trigger, shared),
        ]);
        return {
          totalExecutions,
          flakyTestCount: flakyCases.testCaseIds.length,
        };
      },
    );
  }

  flakyTests(
    params: ListTestsParams,
    signal: AbortSignal | undefined,
  ): Promise<FlakyTestRow[]> {
    const { windowDays, workspace, runner, limit = DEFAULT_LIMIT } = params;
    return this.flakyTestReads.run(testsKey(params), signal, async (shared) => {
      const cases = await this.flakyCases(windowDays, undefined, shared);
      return cancellableRead(this.prisma, shared, (tx) =>
        queryFlakyTests(tx, cases, { workspace, runner, limit }),
      );
    });
  }

  slowestTests(
    params: ListTestsParams,
    signal: AbortSignal | undefined,
  ): Promise<SlowestTestRow[]> {
    const { windowDays, workspace, runner, limit = DEFAULT_LIMIT } = params;
    const cutoff = windowCutoff(windowDays, this.now());
    return this.slowestTestReads.run(testsKey(params), signal, (shared) =>
      this.scan(shared, (tx) =>
        querySlowestTests(tx, { cutoff, workspace, runner, limit }),
      ),
    );
  }

  /** The parts of Workspaces that come from stored executions. */
  async workspaces(
    windowDays: WindowDays,
    signal: AbortSignal,
  ): Promise<{
    readonly stats: WorkspaceAggregateStat[];
    readonly latestClasses: WorkspaceLatestClassAggregate[];
  }> {
    const cutoff = windowCutoff(windowDays, this.now());
    const [stats, latestClasses, flakyCases] = await Promise.all([
      this.scan(signal, (tx) => queryWorkspaceStats(tx, cutoff)),
      this.scan(signal, (tx) => queryWorkspaceLatestClasses(tx, cutoff)),
      this.flakyCases(windowDays, undefined, signal),
    ]);
    const flakyCounts = await queryFlakyCasesByWorkspace(
      this.prisma,
      flakyCases.testCaseIds,
    );
    return {
      latestClasses,
      stats: stats.map((stat) => ({
        ...stat,
        flakyCount: flakyCounts.get(stat.workspace) ?? 0,
      })),
    };
  }
}
