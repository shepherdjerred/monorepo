import {
  DiscordGuildIdSchema,
  HallQueueFamilyIdSchema,
  HallRecordIdSchema,
  type DiscordGuildId,
  type HallQueueFamilyId,
  type HallRecordId,
} from "@scout-for-lol/data";
import type { ScoutHallBaselineInput } from "@scout-for-lol/temporal";
import { prisma, type Db } from "#src/database/index.ts";
import { hallBaselineDuration } from "#src/metrics/progression.ts";
import { calculateHallStandings } from "./history.ts";
import {
  hallCellKey,
  hallRankingsColumns,
  type HallStandings,
  type HallTrackedAccount,
} from "./rankings.ts";

const BASELINE_PERSIST_TX_OPTIONS = {
  maxWait: 10_000,
  timeout: 15_000,
} as const;

type PreparedHallCell = {
  readonly id: string;
  readonly queueFamilyId: HallQueueFamilyId;
  readonly recordId: HallRecordId;
};

type PreparedHallBaseline = {
  readonly runId: string;
  readonly cells: readonly PreparedHallCell[];
  readonly accounts: readonly HallTrackedAccount[];
};

export async function lockHallRecords(
  tx: Pick<Db, "$executeRaw">,
  guildId: DiscordGuildId,
): Promise<void> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('scout-hall-records'), hashtext(${guildId}))`;
}

async function markBaselineFailed(
  input: ScoutHallBaselineInput,
  error: unknown,
): Promise<void> {
  const guildId = DiscordGuildIdSchema.parse(input.guildId);
  const message = error instanceof Error ? error.message : String(error);
  await prisma.$transaction([
    prisma.hallRecordCell.updateMany({
      where: {
        guildId,
        baselineRevision: input.revision,
        baselineStatus: "building",
      },
      data: {
        baselineStatus: "failed",
        errorMessage: message,
        baselineCompletedAt: new Date(),
      },
    }),
    prisma.hallBaselineRun.updateMany({
      where: {
        guildId,
        revision: input.revision,
        baselineState: "building",
      },
      data: {
        baselineState: "failed",
        errorMessage: message,
        completedAt: new Date(),
      },
    }),
  ]);
}

async function prepareBaseline(
  tx: Db,
  input: ScoutHallBaselineInput,
  guildId: DiscordGuildId,
): Promise<PreparedHallBaseline | null> {
  const run = await tx.hallBaselineRun.findUnique({
    where: {
      guildId_revision: { guildId, revision: input.revision },
    },
  });
  if (run === null) throw new Error("Hall baseline run is missing");
  if (run.baselineState === "ready") return null;
  await tx.hallBaselineRun.update({
    where: { id: run.id },
    data: {
      baselineState: "building",
      startedAt: run.startedAt ?? new Date(),
      errorMessage: null,
    },
  });
  await tx.hallRecordCell.updateMany({
    where: {
      guildId,
      baselineRevision: input.revision,
      baselineStatus: "failed",
    },
    data: { baselineStatus: "building", errorMessage: null },
  });
  const rawCells = await tx.hallRecordCell.findMany({
    where: {
      guildId,
      baselineRevision: input.revision,
      baselineStatus: "building",
    },
    select: { id: true, queueFamilyId: true, recordId: true },
  });
  const accounts = await tx.account.findMany({
    where: { serverId: guildId },
    include: { player: true },
    orderBy: { id: "asc" },
  });
  const cells = rawCells.map((cell): PreparedHallCell => ({
    id: cell.id,
    queueFamilyId: HallQueueFamilyIdSchema.parse(cell.queueFamilyId),
    recordId: HallRecordIdSchema.parse(cell.recordId),
  }));
  return { runId: run.id, cells, accounts };
}

async function persistBaseline(
  tx: Db,
  options: {
    readonly input: ScoutHallBaselineInput;
    readonly guildId: DiscordGuildId;
    readonly prepared: PreparedHallBaseline;
    readonly values: ReadonlyMap<string, HallStandings>;
  },
): Promise<boolean> {
  const { input, guildId, prepared, values } = options;
  await lockHallRecords(tx, guildId);
  const run = await tx.hallBaselineRun.findUnique({
    where: { id: prepared.runId },
  });
  if (run === null) throw new Error("Hall baseline run is missing");
  if (run.baselineState === "ready") return false;

  const completedAt = new Date();
  for (const cell of prepared.cells) {
    const standings =
      values.get(hallCellKey(cell.queueFamilyId, cell.recordId)) ?? [];
    const rankings = hallRankingsColumns(standings, input.revision);
    await tx.hallRecordCell.updateMany({
      where: {
        id: cell.id,
        baselineRevision: input.revision,
        baselineStatus: "building",
      },
      data: {
        baselineStatus: "ready",
        baselineValue: rankings.currentValue,
        ...rankings,
        errorMessage: null,
        baselineCompletedAt: completedAt,
      },
    });
  }
  await tx.hallBaselineRun.updateMany({
    where: { id: run.id, baselineState: "building" },
    data: { baselineState: "ready", completedAt, errorMessage: null },
  });
  return true;
}

export async function runHallBaseline(
  input: ScoutHallBaselineInput,
  onProgress?: (rows: number) => void,
): Promise<void> {
  const startedAt = Date.now();
  const guildId = DiscordGuildIdSchema.parse(input.guildId);
  try {
    const prepared = await prisma.$transaction(
      async (tx) => await prepareBaseline(tx, input, guildId),
    );
    if (prepared === null) return;

    const targetCellKeys = new Set(
      prepared.cells.map((cell) =>
        hallCellKey(cell.queueFamilyId, cell.recordId),
      ),
    );
    const recordIds = [...new Set(prepared.cells.map((cell) => cell.recordId))];
    const values = await calculateHallStandings({
      accounts: prepared.accounts,
      targetCellKeys,
      recordIds,
      onProgress,
    });

    const completed = await prisma.$transaction(
      async (tx) =>
        await persistBaseline(tx, { input, guildId, prepared, values }),
      BASELINE_PERSIST_TX_OPTIONS,
    );
    if (!completed) return;
    hallBaselineDuration.observe(
      { status: "ready" },
      (Date.now() - startedAt) / 1000,
    );
  } catch (error) {
    await markBaselineFailed(input, error);
    hallBaselineDuration.observe(
      { status: "failed" },
      (Date.now() - startedAt) / 1000,
    );
    throw error;
  }
}
