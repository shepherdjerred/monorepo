import { z } from "zod";

export const VERDICT_KINDS = [
  "ham",
  "llm_cold_outreach",
  "traditional_spam",
  "phishing",
  "human_recruiting",
  "referral_request",
  "unwanted_marketing",
  "uncertain",
] as const;

export type VerdictKind = (typeof VERDICT_KINDS)[number];

export const SpamVerdictSchema = z.object({
  verdict: z.enum(VERDICT_KINDS),
  confidence: z.number().min(0).max(1),
  category: z.string().min(1),
  reason: z.string().min(1),
  pitchIndicators: z.array(z.string()),
  isSolicited: z.boolean(),
  senderIntent: z.string().min(1),
});

export type SpamVerdict = z.infer<typeof SpamVerdictSchema>;

export type IncomingEmail = {
  readonly id: string;
  readonly accountId: string;
  readonly folderPath: string;
  readonly subject: string;
  readonly fromAddress: string;
  readonly toAddresses: readonly string[];
  readonly receivedAt: string;
  readonly excerptText?: string | null | undefined;
  readonly replyTo?: string | null | undefined;
  readonly returnPath?: string | null | undefined;
  readonly deliveredTo?: string | null | undefined;
  readonly inReplyTo?: string | null | undefined;
  readonly referencesHeader?: string | null | undefined;
  readonly authenticationResults?: string | null | undefined;
  readonly listUnsubscribe?: string | null | undefined;
  readonly listId?: string | null | undefined;
  readonly xSpamHeadersJson?: string | null | undefined;
  readonly contentSha256?: string | null | undefined;
  readonly eventSeq: bigint;
};

export type ObfuscationFlag =
  | "variation_selectors"
  | "unicode_tags"
  | "bidi_overrides"
  | "excessive_invisible_joiners"
  | "mixed_script_confusables";

export type ObfuscationReport = {
  readonly hasObfuscation: boolean;
  readonly flags: readonly ObfuscationFlag[];
  readonly details: readonly string[];
  readonly normalizedFromAddress: string;
  readonly normalizedSubject: string;
  readonly normalizedExcerptText: string;
};

export type AliasClass =
  | "public_contact"
  | "auth_only_magnet"
  | "service_dedicated"
  | "legacy_account"
  | "unknown";

export type AuthStatus =
  | "pass"
  | "fail"
  | "softfail"
  | "neutral"
  | "none"
  | "temperror"
  | "permerror"
  | "unknown";

export type ParsedAuthResults = {
  readonly spf: AuthStatus;
  readonly dkim: AuthStatus;
  readonly dmarc: AuthStatus;
  readonly dkimDomains: readonly string[];
  readonly spfDomain: string | null;
  readonly summary: string;
};

export type AccountMode = "disabled" | "shadow" | "active";

export type SpecialCategoryPolicy =
  | "keep_inbox"
  | "separate_folder"
  | "suspected_spam";

export type AccountPolicyConfig = {
  readonly accountId: string;
  readonly emailAddress: string;
  readonly provider: string;
  readonly mode: AccountMode;
  readonly targetFolder: string;
  readonly useNativeSpamFolder: boolean;
  readonly recruitingPolicy: SpecialCategoryPolicy;
  readonly referralPolicy: SpecialCategoryPolicy;
  readonly filterMarketing: boolean;
};

export type RuleKind =
  | "allowlist"
  | "blocklist"
  | "alias_quarantine"
  | "llm_prompt";

export type RuleAction = "keep" | "move_spam" | "escalate";

export type AntispamRule = {
  readonly id: string;
  readonly kind: RuleKind;
  readonly scopeAccountId?: string | null | undefined;
  readonly matchField?: string | null | undefined;
  readonly matchValue?: string | null | undefined;
  readonly promptText?: string | null | undefined;
  readonly action: RuleAction;
  readonly enabled: boolean;
};

export type FeedbackKind = "false_positive" | "false_negative";

export type FeedbackSample = {
  readonly kind: FeedbackKind;
  readonly fromAddress: string;
  readonly subject: string;
  readonly notes?: string | null | undefined;
};

export type Stage0BypassReason =
  | "rescued"
  | "allowlist"
  | "sent_or_thread"
  | "verified_service_domain";

export type Stage0Result =
  | {
      readonly bypassed: true;
      readonly reason: Stage0BypassReason;
      readonly detail: string;
      readonly matchedRuleId?: string | undefined;
    }
  | {
      readonly bypassed: false;
    };

export type Stage1RuleMatch = {
  readonly ruleId: string;
  readonly kind: "blocklist" | "alias_quarantine";
  readonly action: RuleAction;
  readonly reason: string;
};

export type Stage1Result = {
  readonly auth: ParsedAuthResults;
  readonly aliasClass: AliasClass;
  readonly deliveredToNormalized: string | null;
  readonly fromDomain: string | null;
  readonly returnPathMismatch: boolean;
  readonly replyToMismatch: boolean;
  readonly xSpamScore: number | null;
  readonly sprayFingerprint: string;
  readonly sprayDistinctAliases: number;
  readonly crossAliasSpray: boolean;
  readonly obfuscation: ObfuscationReport;
  readonly matchedRule: Stage1RuleMatch | null;
};

export type PipelineRuntimeFlags = {
  readonly mode: "shadow" | "active";
  readonly tier1Model: string;
  readonly tier2Model: string;
  readonly confidenceThreshold: number;
};

export type ModelClassifyInput = {
  readonly model: string;
  readonly system: string;
  readonly prompt: string;
  readonly tier: "tier1" | "tier2";
  readonly emailId: string;
};

export type ModelClassifyFn = (
  input: ModelClassifyInput,
) => Promise<SpamVerdict>;

export type PipelineContext = {
  readonly accountPolicy: AccountPolicyConfig;
  readonly rules: readonly AntispamRule[];
  readonly isRescued: (mailboxMessageId: string) => Promise<boolean> | boolean;
  readonly isSentRecipient: (
    accountId: string,
    fromAddress: string,
  ) => Promise<boolean> | boolean;
  readonly isRepliedThread: (
    accountId: string,
    inReplyTo: string | null | undefined,
    referencesHeader: string | null | undefined,
  ) => Promise<boolean> | boolean;
  readonly getSprayHits: (
    fingerprint: string,
    currentDeliveredTo: string | null,
  ) => Promise<readonly string[]> | readonly string[];
  readonly getRecentFeedback: (
    accountId: string,
    limit?: number,
  ) => Promise<readonly FeedbackSample[]> | readonly FeedbackSample[];
  readonly classifyWithModel?: ModelClassifyFn | undefined;
};

export type MoveMessageInput = {
  readonly idempotencyKey: string;
  readonly accountId: string;
  readonly messageId: string;
  readonly targetFolder: string;
  readonly reason: string;
};

export type MarkAsSpamInput = {
  readonly idempotencyKey: string;
  readonly accountId: string;
  readonly messageId: string;
  readonly reason: string;
};

export type MoveMessageResult = {
  readonly actionId: string;
};

/**
 * Intentionally restricted to move-only operations.
 * Anti-spam must never delete or expunge mail.
 */
export type MailboxActionPort = {
  readonly moveMessage: (input: MoveMessageInput) => Promise<MoveMessageResult>;
  readonly markAsSpam?: (input: MarkAsSpamInput) => Promise<MoveMessageResult>;
};

export type PipelineStage =
  | "stage0_bypass"
  | "stage1_rule"
  | "stage2_tier1"
  | "stage2_tier2";

export type TierUsed = "none" | "tier1" | "tier2";

export type ActionStatus =
  | "kept"
  | "shadow_would_move"
  | "moved"
  | "undone"
  | "rescued";

export type BaseVerdict = {
  readonly accountId: string;
  readonly mailboxMessageId: string;
  readonly mailboxEventSeq: bigint;
  readonly stage: PipelineStage;
  readonly tierUsed: TierUsed;
  readonly verdict: VerdictKind;
  readonly confidence: number;
  readonly category: string;
  readonly reason: string;
  readonly modelId: string | null;
  readonly actionStatus: ActionStatus;
  readonly targetFolder: string | null;
  readonly mailboxActionId: string | null;
  readonly aliasClass: AliasClass;
  readonly deliveredTo: string | null;
  readonly fromAddress: string;
  readonly subject: string;
  readonly excerptText: string | null;
  readonly pitchIndicators: readonly string[];
  readonly obfuscationFlags: readonly ObfuscationFlag[];
  readonly authSummary: string | null;
};

export type PipelineVerdict = BaseVerdict & {
  readonly sprayFingerprint: string;
  readonly crossAliasSpray: boolean;
};
