import { InMemoryCorpusAndAbuseStore } from "./corpus-store.ts";
import {
  DEFAULT_CONSUMER_ID,
  defaultAccountPolicy,
  isSpamVerdict,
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

type StoredSprayHit = {
  readonly fingerprint: string;
  readonly accountId: string;
  readonly deliveredTo: string;
  readonly fromAddress: string;
  readonly subject: string;
  readonly seenAt: Date;
};

function matchesVerdictFilter(
  item: VerdictRecord,
  filter: VerdictFilter,
): boolean {
  if (filter.accountId !== undefined && item.accountId !== filter.accountId) {
    return false;
  }
  if (filter.verdict !== undefined && item.verdict !== filter.verdict) {
    return false;
  }
  return (
    filter.actionStatus === undefined ||
    item.actionStatus === filter.actionStatus
  );
}

export class InMemoryAntispamRepository implements AntispamRepository {
  private readonly accountPolicies = new Map<string, AccountPolicyRecord>();
  private readonly verdictsById = new Map<string, VerdictRecord>();
  private readonly verdictIdByMessageId = new Map<string, string>();
  private readonly rulesById = new Map<string, RuleRecord>();
  private readonly rescuedByMessageId = new Map<string, RescuedMessageEntry>();
  private readonly feedbackEvents: FeedbackEventRecord[] = [];
  private readonly aliasStatsByKey = new Map<string, AliasStatsRecord>();
  private readonly sprayHits: StoredSprayHit[] = [];
  private readonly cursors = new Map<string, bigint>();
  private readonly now: () => Date;
  private readonly corpusStore: InMemoryCorpusAndAbuseStore;

  constructor(options?: { readonly now?: () => Date }) {
    this.now = options?.now ?? (() => new Date());
    this.corpusStore = new InMemoryCorpusAndAbuseStore(this.now);
  }

  listAccountPolicies(): Promise<readonly AccountPolicyRecord[]> {
    return Promise.resolve(
      [...this.accountPolicies.values()].toSorted((a, b) =>
        a.accountId.localeCompare(b.accountId),
      ),
    );
  }

  upsertAccountPolicy(
    policy: UpsertAccountPolicyInput,
  ): Promise<AccountPolicyRecord> {
    const existing = this.accountPolicies.get(policy.accountId);
    const now = this.now();
    const base =
      existing ??
      defaultAccountPolicy(policy.accountId, {
        ...(policy.emailAddress === undefined
          ? {}
          : { emailAddress: policy.emailAddress }),
        ...(policy.provider === undefined ? {} : { provider: policy.provider }),
      });

    const record: AccountPolicyRecord = {
      accountId: policy.accountId,
      emailAddress: policy.emailAddress ?? base.emailAddress,
      provider: policy.provider ?? base.provider,
      mode: policy.mode ?? base.mode,
      targetFolder: policy.targetFolder ?? base.targetFolder,
      useNativeSpamFolder:
        policy.useNativeSpamFolder ?? base.useNativeSpamFolder,
      recruitingPolicy: policy.recruitingPolicy ?? base.recruitingPolicy,
      referralPolicy: policy.referralPolicy ?? base.referralPolicy,
      filterMarketing: policy.filterMarketing ?? base.filterMarketing,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.accountPolicies.set(policy.accountId, record);
    return Promise.resolve(record);
  }

  getAccountPolicy(
    accountId: string,
    defaults?: { readonly emailAddress?: string; readonly provider?: string },
  ): Promise<AccountPolicyRecord> {
    const existing = this.accountPolicies.get(accountId);
    if (existing !== undefined) {
      return Promise.resolve(existing);
    }
    const now = this.now();
    const seeded: AccountPolicyRecord = {
      ...defaultAccountPolicy(accountId, defaults),
      createdAt: now,
      updatedAt: now,
    };
    this.accountPolicies.set(accountId, seeded);
    return Promise.resolve(seeded);
  }

  saveVerdict(input: SaveVerdictInput): Promise<VerdictRecord> {
    const now = this.now();
    const existingId = this.verdictIdByMessageId.get(input.mailboxMessageId);
    const existing =
      existingId === undefined ? undefined : this.verdictsById.get(existingId);
    const id = existing?.id ?? crypto.randomUUID();
    const record: VerdictRecord = {
      ...input,
      id,
      pitchIndicators: [...input.pitchIndicators],
      obfuscationFlags: [...input.obfuscationFlags],
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.verdictsById.set(id, record);
    this.verdictIdByMessageId.set(input.mailboxMessageId, id);
    return Promise.resolve(record);
  }

  listVerdicts(filter: VerdictFilter = {}): Promise<readonly VerdictRecord[]> {
    const filtered = [...this.verdictsById.values()]
      .filter((item) => matchesVerdictFilter(item, filter))
      .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
      .slice(0, filter.limit ?? 100);
    return Promise.resolve(filtered);
  }

  getVerdict(id: string): Promise<VerdictRecord | null> {
    return Promise.resolve(this.verdictsById.get(id) ?? null);
  }

  getVerdictByMessageId(
    mailboxMessageId: string,
  ): Promise<VerdictRecord | null> {
    const id = this.verdictIdByMessageId.get(mailboxMessageId);
    return Promise.resolve(
      id === undefined ? null : (this.verdictsById.get(id) ?? null),
    );
  }

  updateVerdictAction(
    id: string,
    patch: VerdictActionPatch,
  ): Promise<VerdictRecord | null> {
    const existing = this.verdictsById.get(id);
    if (existing === undefined) {
      return Promise.resolve(null);
    }
    const updated: VerdictRecord = {
      ...existing,
      actionStatus: patch.actionStatus ?? existing.actionStatus,
      targetFolder:
        patch.targetFolder === undefined
          ? existing.targetFolder
          : patch.targetFolder,
      mailboxActionId:
        patch.mailboxActionId === undefined
          ? existing.mailboxActionId
          : patch.mailboxActionId,
      updatedAt: this.now(),
    };
    this.verdictsById.set(id, updated);
    return Promise.resolve(updated);
  }

  listRules(): Promise<readonly RuleRecord[]> {
    return Promise.resolve(
      [...this.rulesById.values()].toSorted(
        (a, b) => b.createdAt.getTime() - a.createdAt.getTime(),
      ),
    );
  }

  upsertRule(rule: UpsertRuleInput): Promise<RuleRecord> {
    const now = this.now();
    const id = rule.id ?? crypto.randomUUID();
    const existing = this.rulesById.get(id);
    const record: RuleRecord = {
      id,
      kind: rule.kind,
      scopeAccountId: rule.scopeAccountId ?? null,
      matchField: rule.matchField ?? null,
      matchValue: rule.matchValue ?? null,
      promptText: rule.promptText ?? null,
      action: rule.action,
      enabled: rule.enabled ?? true,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.rulesById.set(id, record);
    return Promise.resolve(record);
  }

  deleteRule(id: string): Promise<boolean> {
    return Promise.resolve(this.rulesById.delete(id));
  }

  isRescued(mailboxMessageId: string): Promise<boolean> {
    return Promise.resolve(this.rescuedByMessageId.has(mailboxMessageId));
  }

  markRescued(entry: RescuedMessageEntry): Promise<RescuedMessageEntry> {
    const existing = this.rescuedByMessageId.get(entry.mailboxMessageId);
    const stored: RescuedMessageEntry = {
      ...entry,
      rescuedAt: existing?.rescuedAt ?? entry.rescuedAt ?? this.now(),
    };
    this.rescuedByMessageId.set(entry.mailboxMessageId, stored);
    return Promise.resolve(stored);
  }

  recordFeedback(event: FeedbackEventInput): Promise<FeedbackEventRecord> {
    const record: FeedbackEventRecord = {
      id: crypto.randomUUID(),
      verdictId: event.verdictId ?? null,
      mailboxMessageId: event.mailboxMessageId,
      accountId: event.accountId,
      kind: event.kind,
      source: event.source,
      fromAddress: event.fromAddress,
      subject: event.subject,
      notes: event.notes ?? null,
      createdAt: this.now(),
    };
    this.feedbackEvents.push(record);
    return Promise.resolve(record);
  }

  listRecentFeedback(
    limit = 20,
    accountId?: string,
  ): Promise<readonly FeedbackEventRecord[]> {
    return Promise.resolve(
      this.feedbackEvents
        .filter(
          (item) => accountId === undefined || item.accountId === accountId,
        )
        .toSorted((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
        .slice(0, limit),
    );
  }

  incrementAliasStats(
    accountId: string,
    deliveredTo: string,
    isSpam: boolean,
    isRescued: boolean,
  ): Promise<AliasStatsRecord> {
    const normalized = deliveredTo.trim().toLowerCase();
    const key = `${accountId}::${normalized}`;
    const existing = this.aliasStatsByKey.get(key);
    const record: AliasStatsRecord = {
      id: existing?.id ?? crypto.randomUUID(),
      accountId,
      deliveredTo: normalized,
      totalCount: (existing?.totalCount ?? 0) + 1,
      spamCount: (existing?.spamCount ?? 0) + (isSpam ? 1 : 0),
      rescuedCount: (existing?.rescuedCount ?? 0) + (isRescued ? 1 : 0),
      lastSeenAt: this.now(),
    };
    this.aliasStatsByKey.set(key, record);
    return Promise.resolve(record);
  }

  listAliasStats(limit = 100): Promise<readonly AliasStatsRecord[]> {
    return Promise.resolve(
      [...this.aliasStatsByKey.values()]
        .toSorted(
          (a, b) =>
            b.spamCount - a.spamCount ||
            b.totalCount - a.totalCount ||
            b.lastSeenAt.getTime() - a.lastSeenAt.getTime(),
        )
        .slice(0, limit),
    );
  }

  recordSprayHit(hit: SprayHitInput): Promise<void> {
    this.sprayHits.push({
      fingerprint: hit.fingerprint,
      accountId: hit.accountId,
      deliveredTo: hit.deliveredTo.trim().toLowerCase(),
      fromAddress: hit.fromAddress,
      subject: hit.subject,
      seenAt: hit.seenAt ?? this.now(),
    });
    return Promise.resolve();
  }

  listDistinctSprayAliases(
    fingerprint: string,
    since: Date,
  ): Promise<readonly string[]> {
    const aliases = new Set<string>();
    const sinceMs = since.getTime();
    for (const hit of this.sprayHits) {
      if (hit.fingerprint === fingerprint && hit.seenAt.getTime() >= sinceMs) {
        aliases.add(hit.deliveredTo);
      }
    }
    return Promise.resolve([...aliases]);
  }

  async countDistinctSprayAliases(
    fingerprint: string,
    since: Date,
  ): Promise<number> {
    const aliases = await this.listDistinctSprayAliases(fingerprint, since);
    return aliases.length;
  }

  getCursor(consumerId = DEFAULT_CONSUMER_ID): Promise<bigint> {
    return Promise.resolve(this.cursors.get(consumerId) ?? 0n);
  }

  setCursor(consumerId: string, lastEventSeq: bigint): Promise<void> {
    this.cursors.set(consumerId, lastEventSeq);
    return Promise.resolve();
  }

  getOverviewStats(consumerId = DEFAULT_CONSUMER_ID): Promise<OverviewStats> {
    const verdicts = [...this.verdictsById.values()];
    const spamCaught = verdicts.filter((v) => isSpamVerdict(v.verdict)).length;
    const rescuedCount = Math.max(
      verdicts.filter(
        (v) => v.actionStatus === "rescued" || v.actionStatus === "undone",
      ).length,
      this.rescuedByMessageId.size,
    );
    return Promise.resolve({
      totalVerdicts: verdicts.length,
      spamCaught,
      shadowWouldMove: verdicts.filter(
        (v) => v.actionStatus === "shadow_would_move",
      ).length,
      movedCount: verdicts.filter((v) => v.actionStatus === "moved").length,
      rescuedCount,
      falsePositiveRate:
        spamCaught > 0 ? Math.min(1, rescuedCount / spamCaught) : 0,
      cursorEventSeq: this.cursors.get(consumerId) ?? 0n,
    });
  }

  pruneOldExcerpts(olderThan: Date): Promise<number> {
    const cutoffMs = olderThan.getTime();
    let pruned = 0;
    for (const [id, verdict] of this.verdictsById.entries()) {
      if (
        verdict.excerptText !== null &&
        verdict.createdAt.getTime() < cutoffMs
      ) {
        this.verdictsById.set(id, {
          ...verdict,
          excerptText: null,
          updatedAt: this.now(),
        });
        pruned += 1;
      }
    }
    return Promise.resolve(pruned);
  }

  upsertTrainingLabel = (input: UpsertTrainingLabelInput) =>
    Promise.resolve(this.corpusStore.upsertTrainingLabel(input));
  listTrainingLabels = (limit = 1000) =>
    Promise.resolve(this.corpusStore.listTrainingLabels(limit));
  getCorpusStats = () => Promise.resolve(this.corpusStore.getCorpusStats());
  recordAbuseReport = (input: RecordAbuseReportInput) =>
    Promise.resolve(this.corpusStore.recordAbuseReport(input));
  listAbuseReportsForVerdict = (verdictId: string) =>
    Promise.resolve(this.corpusStore.listAbuseReportsForVerdict(verdictId));
}
