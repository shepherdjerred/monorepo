import type { PrismaClient } from "#generated/prisma/client.ts";
import { mapAbuseReport, mapTrainingLabel } from "./prisma-mappers.ts";
import type {
  AbuseReportRecord,
  CorpusStats,
  RecordAbuseReportInput,
  TrainingLabelRecord,
  UpsertTrainingLabelInput,
} from "./repository.ts";

function buildTrainingLabelFields(
  input: UpsertTrainingLabelInput,
  labeledAt: Date,
) {
  return {
    verdictId: input.verdictId ?? null,
    accountId: input.accountId,
    trueVerdict: input.trueVerdict,
    predictedVerdict: input.predictedVerdict ?? null,
    predictedConfidence: input.predictedConfidence ?? null,
    wasCorrection: input.wasCorrection,
    fromAddress: input.fromAddress,
    subject: input.subject,
    deliveredTo: input.deliveredTo ?? null,
    excerptText: input.excerptText ?? null,
    s3RawKey: input.s3RawKey ?? null,
    notes: input.notes ?? null,
    labeledBy: input.labeledBy ?? "operator",
    labeledAt,
  };
}

export async function prismaUpsertTrainingLabel(
  prisma: PrismaClient,
  input: UpsertTrainingLabelInput,
): Promise<TrainingLabelRecord> {
  const data = buildTrainingLabelFields(input, new Date());
  const row = await prisma.trainingLabel.upsert({
    where: { mailboxMessageId: input.mailboxMessageId },
    create: { mailboxMessageId: input.mailboxMessageId, ...data },
    update: data,
  });
  return mapTrainingLabel(row);
}

export async function prismaListTrainingLabels(
  prisma: PrismaClient,
  limit = 1000,
): Promise<readonly TrainingLabelRecord[]> {
  const rows = await prisma.trainingLabel.findMany({
    orderBy: { labeledAt: "desc" },
    take: limit,
  });
  return rows.map((row) => mapTrainingLabel(row));
}

export async function prismaGetCorpusStats(
  prisma: PrismaClient,
): Promise<CorpusStats> {
  const [totalLabeled, correctionsCount, grouped] = await Promise.all([
    prisma.trainingLabel.count(),
    prisma.trainingLabel.count({ where: { wasCorrection: true } }),
    prisma.trainingLabel.groupBy({
      by: ["trueVerdict"],
      _count: { trueVerdict: true },
    }),
  ]);
  const byVerdict: Record<string, number> = {};
  for (const entry of grouped) {
    byVerdict[entry.trueVerdict] = entry._count.trueVerdict;
  }
  return { totalLabeled, correctionsCount, byVerdict };
}

export async function prismaRecordAbuseReport(
  prisma: PrismaClient,
  input: RecordAbuseReportInput,
): Promise<AbuseReportRecord> {
  const row = await prisma.abuseReport.upsert({
    where: {
      verdictId_channel: {
        verdictId: input.verdictId,
        channel: input.channel,
      },
    },
    create: {
      verdictId: input.verdictId,
      mailboxMessageId: input.mailboxMessageId,
      accountId: input.accountId,
      channel: input.channel,
      recipient: input.recipient,
      status: input.status,
      externalId: input.externalId ?? null,
      error: input.error ?? null,
    },
    update: {
      recipient: input.recipient,
      status: input.status,
      externalId: input.externalId ?? null,
      error: input.error ?? null,
      reportedAt: new Date(),
    },
  });
  return mapAbuseReport(row);
}

export async function prismaListAbuseReportsForVerdict(
  prisma: PrismaClient,
  verdictId: string,
): Promise<readonly AbuseReportRecord[]> {
  const rows = await prisma.abuseReport.findMany({
    where: { verdictId },
    orderBy: { reportedAt: "desc" },
  });
  return rows.map((row) => mapAbuseReport(row));
}

export class InMemoryCorpusAndAbuseStore {
  private readonly labelsByMsg = new Map<string, TrainingLabelRecord>();
  private readonly reportsByKey = new Map<string, AbuseReportRecord>();

  constructor(private readonly now: () => Date) {}

  upsertTrainingLabel(input: UpsertTrainingLabelInput): TrainingLabelRecord {
    const existing = this.labelsByMsg.get(input.mailboxMessageId);
    const record: TrainingLabelRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      mailboxMessageId: input.mailboxMessageId,
      ...buildTrainingLabelFields(input, this.now()),
    };
    this.labelsByMsg.set(input.mailboxMessageId, record);
    return record;
  }

  listTrainingLabels(limit = 1000): readonly TrainingLabelRecord[] {
    return [...this.labelsByMsg.values()]
      .toSorted((a, b) => b.labeledAt.getTime() - a.labeledAt.getTime())
      .slice(0, limit);
  }

  getCorpusStats(): CorpusStats {
    const all = [...this.labelsByMsg.values()];
    const byVerdict: Record<string, number> = {};
    let correctionsCount = 0;
    for (const item of all) {
      byVerdict[item.trueVerdict] = (byVerdict[item.trueVerdict] ?? 0) + 1;
      if (item.wasCorrection) correctionsCount += 1;
    }
    return { totalLabeled: all.length, correctionsCount, byVerdict };
  }

  recordAbuseReport(input: RecordAbuseReportInput): AbuseReportRecord {
    const key = `${input.verdictId}::${input.channel}`;
    const existing = this.reportsByKey.get(key);
    const record: AbuseReportRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      verdictId: input.verdictId,
      mailboxMessageId: input.mailboxMessageId,
      accountId: input.accountId,
      channel: input.channel,
      recipient: input.recipient,
      status: input.status,
      externalId: input.externalId ?? null,
      error: input.error ?? null,
      reportedAt: this.now(),
    };
    this.reportsByKey.set(key, record);
    return record;
  }

  listAbuseReportsForVerdict(verdictId: string): readonly AbuseReportRecord[] {
    return [...this.reportsByKey.values()]
      .filter((item) => item.verdictId === verdictId)
      .toSorted((a, b) => b.reportedAt.getTime() - a.reportedAt.getTime());
  }
}
