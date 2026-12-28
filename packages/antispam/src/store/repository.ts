import type {
  AccountMode,
  AccountPolicyConfig,
  ActionStatus,
  AntispamRule,
  BaseVerdict,
  FeedbackKind,
  RuleAction,
  RuleKind,
  SpecialCategoryPolicy,
  VerdictKind,
} from "@shepherdjerred/antispam/engine/types.ts";

export const DEFAULT_CONSUMER_ID = "antispam";
export const DEFAULT_TARGET_FOLDER = "Suspected Spam";

export type AccountPolicyRecord = AccountPolicyConfig & {
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type UpsertAccountPolicyInput = {
  readonly accountId: string;
  readonly emailAddress?: string | undefined;
  readonly provider?: string | undefined;
  readonly mode?: AccountMode | undefined;
  readonly targetFolder?: string | undefined;
  readonly recruitingPolicy?: SpecialCategoryPolicy | undefined;
  readonly referralPolicy?: SpecialCategoryPolicy | undefined;
  readonly filterMarketing?: boolean | undefined;
};

export type VerdictRecord = BaseVerdict & {
  readonly id: string;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type SaveVerdictInput = Omit<
  VerdictRecord,
  "id" | "createdAt" | "updatedAt"
>;

export type VerdictFilter = {
  readonly accountId?: string | undefined;
  readonly verdict?: VerdictKind | undefined;
  readonly actionStatus?: ActionStatus | undefined;
  readonly limit?: number | undefined;
};

export type VerdictActionPatch = {
  readonly actionStatus?: ActionStatus | undefined;
  readonly targetFolder?: string | null | undefined;
  readonly mailboxActionId?: string | null | undefined;
};

export type RuleRecord = AntispamRule & {
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type UpsertRuleInput = {
  readonly id?: string | undefined;
  readonly kind: RuleKind;
  readonly scopeAccountId?: string | null | undefined;
  readonly matchField?: string | null | undefined;
  readonly matchValue?: string | null | undefined;
  readonly promptText?: string | null | undefined;
  readonly action: RuleAction;
  readonly enabled?: boolean | undefined;
};

export type RescuedMessageEntry = {
  readonly mailboxMessageId: string;
  readonly accountId: string;
  readonly fromAddress: string;
  readonly reason: string;
  readonly rescuedAt?: Date | undefined;
};

export type FeedbackEventInput = {
  readonly verdictId?: string | null | undefined;
  readonly mailboxMessageId: string;
  readonly accountId: string;
  readonly kind: FeedbackKind;
  readonly source: string;
  readonly fromAddress: string;
  readonly subject: string;
  readonly notes?: string | null | undefined;
};

export type FeedbackEventRecord = {
  readonly id: string;
  readonly verdictId: string | null;
  readonly mailboxMessageId: string;
  readonly accountId: string;
  readonly kind: FeedbackKind;
  readonly source: string;
  readonly fromAddress: string;
  readonly subject: string;
  readonly notes: string | null;
  readonly createdAt: Date;
};

export type AliasStatsRecord = {
  readonly id: string;
  readonly accountId: string;
  readonly deliveredTo: string;
  readonly totalCount: number;
  readonly spamCount: number;
  readonly rescuedCount: number;
  readonly lastSeenAt: Date;
};

export type SprayHitInput = {
  readonly fingerprint: string;
  readonly accountId: string;
  readonly deliveredTo: string;
  readonly fromAddress: string;
  readonly subject: string;
  readonly seenAt?: Date | undefined;
};

export type OverviewStats = {
  readonly totalVerdicts: number;
  readonly spamCaught: number;
  readonly shadowWouldMove: number;
  readonly movedCount: number;
  readonly rescuedCount: number;
  readonly falsePositiveRate: number;
  readonly cursorEventSeq: bigint;
};

export const SPAM_VERDICT_KINDS: ReadonlySet<VerdictKind> = new Set([
  "llm_cold_outreach",
  "traditional_spam",
  "phishing",
  "unwanted_marketing",
]);

export function isSpamVerdict(verdict: VerdictKind): boolean {
  return SPAM_VERDICT_KINDS.has(verdict);
}

export function defaultAccountPolicy(
  accountId: string,
  defaults?: { readonly emailAddress?: string; readonly provider?: string },
): Omit<AccountPolicyRecord, "createdAt" | "updatedAt"> {
  return {
    accountId,
    emailAddress: defaults?.emailAddress ?? `${accountId}@unknown.local`,
    provider: defaults?.provider ?? "imap",
    mode: "shadow",
    targetFolder: DEFAULT_TARGET_FOLDER,
    recruitingPolicy: "keep_inbox",
    referralPolicy: "keep_inbox",
    filterMarketing: false,
  };
}

export type AntispamRepository = {
  // Accounts
  readonly listAccountPolicies: () => Promise<readonly AccountPolicyRecord[]>;
  readonly upsertAccountPolicy: (
    policy: UpsertAccountPolicyInput,
  ) => Promise<AccountPolicyRecord>;
  readonly getAccountPolicy: (
    accountId: string,
    defaults?: { readonly emailAddress?: string; readonly provider?: string },
  ) => Promise<AccountPolicyRecord>;

  // Verdicts
  readonly saveVerdict: (verdict: SaveVerdictInput) => Promise<VerdictRecord>;
  readonly listVerdicts: (
    filter?: VerdictFilter,
  ) => Promise<readonly VerdictRecord[]>;
  readonly getVerdict: (id: string) => Promise<VerdictRecord | null>;
  readonly getVerdictByMessageId: (
    mailboxMessageId: string,
  ) => Promise<VerdictRecord | null>;
  readonly updateVerdictAction: (
    id: string,
    patch: VerdictActionPatch,
  ) => Promise<VerdictRecord | null>;

  // Rules
  readonly listRules: () => Promise<readonly RuleRecord[]>;
  readonly upsertRule: (rule: UpsertRuleInput) => Promise<RuleRecord>;
  readonly deleteRule: (id: string) => Promise<boolean>;

  // Rescues & Feedback
  readonly isRescued: (mailboxMessageId: string) => Promise<boolean>;
  readonly markRescued: (
    entry: RescuedMessageEntry,
  ) => Promise<RescuedMessageEntry>;
  readonly recordFeedback: (
    event: FeedbackEventInput,
  ) => Promise<FeedbackEventRecord>;
  readonly listRecentFeedback: (
    limit?: number,
    accountId?: string,
  ) => Promise<readonly FeedbackEventRecord[]>;

  // Aliases & Spray
  readonly incrementAliasStats: (
    accountId: string,
    deliveredTo: string,
    isSpam: boolean,
    isRescued: boolean,
  ) => Promise<AliasStatsRecord>;
  readonly listAliasStats: (
    limit?: number,
  ) => Promise<readonly AliasStatsRecord[]>;
  readonly recordSprayHit: (hit: SprayHitInput) => Promise<void>;
  readonly countDistinctSprayAliases: (
    fingerprint: string,
    since: Date,
  ) => Promise<number>;
  readonly listDistinctSprayAliases: (
    fingerprint: string,
    since: Date,
  ) => Promise<readonly string[]>;

  // Cursor
  readonly getCursor: (consumerId?: string) => Promise<bigint>;
  readonly setCursor: (
    consumerId: string,
    lastEventSeq: bigint,
  ) => Promise<void>;

  // Overview & Maintenance
  readonly getOverviewStats: (consumerId?: string) => Promise<OverviewStats>;
  readonly pruneOldExcerpts: (olderThan: Date) => Promise<number>;
};
