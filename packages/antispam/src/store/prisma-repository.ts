import type { PrismaClient } from "#generated/prisma/client.ts";
import {
  prismaGetCorpusStats,
  prismaListAbuseReportsForVerdict,
  prismaListTrainingLabels,
  prismaRecordAbuseReport,
  prismaUpsertTrainingLabel,
} from "./corpus-store.ts";
import {
  buildAccountPolicyUpsertPayloads,
  buildVerdictActionPatch,
  buildVerdictWritePayload,
  mapAccountPolicy,
  mapAliasStats,
  mapFeedback,
  mapRule,
  mapVerdict,
} from "./prisma-mappers.ts";
import {
  DEFAULT_CONSUMER_ID,
  SPAM_VERDICT_KINDS,
  defaultAccountPolicy,
  type AccountPolicyRecord,
  type AliasStatsRecord,
  type AntispamRepository,
  type FeedbackEventInput,
  type FeedbackEventRecord,
  type OverviewStats,
  type RecordAbuseReportInput,
  type RescuedMessageEntry,
  type RuleRecord,
  type SaveVerdictInput,
  type SprayHitInput,
  type UpsertAccountPolicyInput,
  type UpsertRuleInput,
  type UpsertTrainingLabelInput,
  type VerdictActionPatch,
  type VerdictFilter,
  type VerdictRecord,
} from "./repository.ts";

export class PrismaAntispamRepository implements AntispamRepository {
  constructor(private readonly prisma: PrismaClient) {}

  async listAccountPolicies(): Promise<readonly AccountPolicyRecord[]> {
    const rows = await this.prisma.accountPolicy.findMany({
      orderBy: { accountId: "asc" },
    });
    return rows.map((row) => mapAccountPolicy(row));
  }

  async upsertAccountPolicy(
    policy: UpsertAccountPolicyInput,
  ): Promise<AccountPolicyRecord> {
    const { create, update } = buildAccountPolicyUpsertPayloads(policy);
    const row = await this.prisma.accountPolicy.upsert({
      where: { accountId: policy.accountId },
      create,
      update,
    });
    return mapAccountPolicy(row);
  }

  async getAccountPolicy(
    accountId: string,
    defaults?: { readonly emailAddress?: string; readonly provider?: string },
  ): Promise<AccountPolicyRecord> {
    const existing = await this.prisma.accountPolicy.findUnique({
      where: { accountId },
    });
    if (existing !== null) {
      return mapAccountPolicy(existing);
    }
    const created = await this.prisma.accountPolicy.upsert({
      where: { accountId },
      create: defaultAccountPolicy(accountId, defaults),
      update: {},
    });
    return mapAccountPolicy(created);
  }

  async saveVerdict(verdict: SaveVerdictInput): Promise<VerdictRecord> {
    const data = buildVerdictWritePayload(verdict);
    const row = await this.prisma.verdict.upsert({
      where: { mailboxMessageId: verdict.mailboxMessageId },
      create: data,
      update: data,
    });
    return mapVerdict(row);
  }

  async listVerdicts(
    filter: VerdictFilter = {},
  ): Promise<readonly VerdictRecord[]> {
    const rows = await this.prisma.verdict.findMany({
      where: {
        ...(filter.accountId === undefined
          ? {}
          : { accountId: filter.accountId }),
        ...(filter.verdict === undefined ? {} : { verdict: filter.verdict }),
        ...(filter.actionStatus === undefined
          ? {}
          : { actionStatus: filter.actionStatus }),
      },
      orderBy: { createdAt: "desc" },
      take: filter.limit ?? 100,
    });
    return rows.map((row) => mapVerdict(row));
  }

  async getVerdict(id: string): Promise<VerdictRecord | null> {
    const row = await this.prisma.verdict.findUnique({ where: { id } });
    return row === null ? null : mapVerdict(row);
  }

  async getVerdictByMessageId(
    mailboxMessageId: string,
  ): Promise<VerdictRecord | null> {
    const row = await this.prisma.verdict.findUnique({
      where: { mailboxMessageId },
    });
    return row === null ? null : mapVerdict(row);
  }

  async updateVerdictAction(
    id: string,
    patch: VerdictActionPatch,
  ): Promise<VerdictRecord | null> {
    const existing = await this.prisma.verdict.findUnique({ where: { id } });
    if (existing === null) {
      return null;
    }
    const row = await this.prisma.verdict.update({
      where: { id },
      data: buildVerdictActionPatch(patch),
    });
    return mapVerdict(row);
  }

  async listRules(): Promise<readonly RuleRecord[]> {
    const rows = await this.prisma.rule.findMany({
      orderBy: { createdAt: "desc" },
    });
    return rows.map((row) => mapRule(row));
  }

  async upsertRule(rule: UpsertRuleInput): Promise<RuleRecord> {
    const data = {
      kind: rule.kind,
      scopeAccountId: rule.scopeAccountId ?? null,
      matchField: rule.matchField ?? null,
      matchValue: rule.matchValue ?? null,
      promptText: rule.promptText ?? null,
      action: rule.action,
      enabled: rule.enabled ?? true,
    };
    const row =
      rule.id === undefined
        ? await this.prisma.rule.create({ data })
        : await this.prisma.rule.upsert({
            where: { id: rule.id },
            create: { id: rule.id, ...data },
            update: data,
          });
    return mapRule(row);
  }

  async deleteRule(id: string): Promise<boolean> {
    const result = await this.prisma.rule.deleteMany({ where: { id } });
    return result.count > 0;
  }

  async isRescued(mailboxMessageId: string): Promise<boolean> {
    const row = await this.prisma.rescuedMessage.findUnique({
      where: { mailboxMessageId },
      select: { mailboxMessageId: true },
    });
    return row !== null;
  }

  async markRescued(entry: RescuedMessageEntry): Promise<RescuedMessageEntry> {
    const row = await this.prisma.rescuedMessage.upsert({
      where: { mailboxMessageId: entry.mailboxMessageId },
      create: {
        mailboxMessageId: entry.mailboxMessageId,
        accountId: entry.accountId,
        fromAddress: entry.fromAddress,
        reason: entry.reason,
        ...(entry.rescuedAt === undefined
          ? {}
          : { rescuedAt: entry.rescuedAt }),
      },
      update: {
        accountId: entry.accountId,
        fromAddress: entry.fromAddress,
        reason: entry.reason,
      },
    });
    return {
      mailboxMessageId: row.mailboxMessageId,
      accountId: row.accountId,
      fromAddress: row.fromAddress,
      reason: row.reason,
      rescuedAt: row.rescuedAt,
    };
  }

  async recordFeedback(
    event: FeedbackEventInput,
  ): Promise<FeedbackEventRecord> {
    const row = await this.prisma.feedbackEvent.create({
      data: {
        verdictId: event.verdictId ?? null,
        mailboxMessageId: event.mailboxMessageId,
        accountId: event.accountId,
        kind: event.kind,
        source: event.source,
        fromAddress: event.fromAddress,
        subject: event.subject,
        notes: event.notes ?? null,
      },
    });
    return mapFeedback(row);
  }

  async listRecentFeedback(
    limit = 20,
    accountId?: string,
  ): Promise<readonly FeedbackEventRecord[]> {
    const rows = await this.prisma.feedbackEvent.findMany({
      where: accountId === undefined ? {} : { accountId },
      orderBy: { createdAt: "desc" },
      take: limit,
    });
    return rows.map((row) => mapFeedback(row));
  }

  async incrementAliasStats(
    accountId: string,
    deliveredTo: string,
    isSpam: boolean,
    isRescued: boolean,
  ): Promise<AliasStatsRecord> {
    const normalized = deliveredTo.trim().toLowerCase();
    const row = await this.prisma.aliasStats.upsert({
      where: { accountId_deliveredTo: { accountId, deliveredTo: normalized } },
      create: {
        accountId,
        deliveredTo: normalized,
        totalCount: 1,
        spamCount: isSpam ? 1 : 0,
        rescuedCount: isRescued ? 1 : 0,
        lastSeenAt: new Date(),
      },
      update: {
        totalCount: { increment: 1 },
        ...(isSpam ? { spamCount: { increment: 1 } } : {}),
        ...(isRescued ? { rescuedCount: { increment: 1 } } : {}),
        lastSeenAt: new Date(),
      },
    });
    return mapAliasStats(row);
  }

  async listAliasStats(limit = 100): Promise<readonly AliasStatsRecord[]> {
    const rows = await this.prisma.aliasStats.findMany({
      orderBy: [
        { spamCount: "desc" },
        { totalCount: "desc" },
        { lastSeenAt: "desc" },
      ],
      take: limit,
    });
    return rows.map((row) => mapAliasStats(row));
  }

  async recordSprayHit(hit: SprayHitInput): Promise<void> {
    await this.prisma.sprayFingerprint.create({
      data: {
        fingerprint: hit.fingerprint,
        accountId: hit.accountId,
        deliveredTo: hit.deliveredTo.trim().toLowerCase(),
        fromAddress: hit.fromAddress,
        subject: hit.subject,
        ...(hit.seenAt === undefined ? {} : { seenAt: hit.seenAt }),
      },
    });
  }

  async listDistinctSprayAliases(
    fingerprint: string,
    since: Date,
  ): Promise<readonly string[]> {
    const rows = await this.prisma.sprayFingerprint.findMany({
      where: { fingerprint, seenAt: { gte: since } },
      distinct: ["deliveredTo"],
      select: { deliveredTo: true },
    });
    return rows.map((row) => row.deliveredTo);
  }

  async countDistinctSprayAliases(
    fingerprint: string,
    since: Date,
  ): Promise<number> {
    const aliases = await this.listDistinctSprayAliases(fingerprint, since);
    return aliases.length;
  }

  async getCursor(consumerId = DEFAULT_CONSUMER_ID): Promise<bigint> {
    const row = await this.prisma.consumerCursor.findUnique({
      where: { consumerId },
    });
    return row?.lastEventSeq ?? 0n;
  }

  async setCursor(consumerId: string, lastEventSeq: bigint): Promise<void> {
    await this.prisma.consumerCursor.upsert({
      where: { consumerId },
      create: { consumerId, lastEventSeq },
      update: { lastEventSeq },
    });
  }

  async getOverviewStats(
    consumerId = DEFAULT_CONSUMER_ID,
  ): Promise<OverviewStats> {
    const [
      totalVerdicts,
      spamCaught,
      shadowWouldMove,
      movedCount,
      rescuedVerdicts,
      rescuedTableCount,
      cursorEventSeq,
    ] = await Promise.all([
      this.prisma.verdict.count(),
      this.prisma.verdict.count({
        where: { verdict: { in: [...SPAM_VERDICT_KINDS] } },
      }),
      this.prisma.verdict.count({
        where: { actionStatus: "shadow_would_move" },
      }),
      this.prisma.verdict.count({ where: { actionStatus: "moved" } }),
      this.prisma.verdict.count({
        where: { actionStatus: { in: ["rescued", "undone"] } },
      }),
      this.prisma.rescuedMessage.count(),
      this.getCursor(consumerId),
    ]);
    const rescuedCount = Math.max(rescuedVerdicts, rescuedTableCount);
    const falsePositiveRate =
      spamCaught > 0 ? Math.min(1, rescuedCount / spamCaught) : 0;
    return {
      totalVerdicts,
      spamCaught,
      shadowWouldMove,
      movedCount,
      rescuedCount,
      falsePositiveRate,
      cursorEventSeq,
    };
  }

  async pruneOldExcerpts(olderThan: Date): Promise<number> {
    const result = await this.prisma.verdict.updateMany({
      where: { excerptText: { not: null }, createdAt: { lt: olderThan } },
      data: { excerptText: null },
    });
    return result.count;
  }

  upsertTrainingLabel(input: UpsertTrainingLabelInput) {
    return prismaUpsertTrainingLabel(this.prisma, input);
  }

  listTrainingLabels(limit = 1000) {
    return prismaListTrainingLabels(this.prisma, limit);
  }

  getCorpusStats() {
    return prismaGetCorpusStats(this.prisma);
  }

  recordAbuseReport(input: RecordAbuseReportInput) {
    return prismaRecordAbuseReport(this.prisma, input);
  }

  listAbuseReportsForVerdict(verdictId: string) {
    return prismaListAbuseReportsForVerdict(this.prisma, verdictId);
  }
}
