import { z } from "zod";
import type {
  AbuseReport as PrismaAbuseReport,
  AccountPolicy as PrismaAccountPolicy,
  AliasStats as PrismaAliasStats,
  FeedbackEvent as PrismaFeedbackEvent,
  Rule as PrismaRule,
  TrainingLabel as PrismaTrainingLabel,
  Verdict as PrismaVerdict,
} from "#generated/prisma/client.ts";
import {
  VERDICT_KINDS,
  type ObfuscationFlag,
} from "@shepherdjerred/antispam/engine/types.ts";
import {
  defaultAccountPolicy,
  type AbuseReportRecord,
  type AccountPolicyRecord,
  type AliasStatsRecord,
  type FeedbackEventRecord,
  type RuleRecord,
  type SaveVerdictInput,
  type TrainingLabelRecord,
  type UpsertAccountPolicyInput,
  type VerdictActionPatch,
  type VerdictRecord,
} from "./repository.ts";

const AccountModeSchema = z.enum(["disabled", "shadow", "active"]);
const SpecialCategoryPolicySchema = z.enum([
  "keep_inbox",
  "separate_folder",
  "suspected_spam",
]);
const PipelineStageSchema = z.enum([
  "stage0_bypass",
  "stage1_rule",
  "stage2_tier1",
  "stage2_tier2",
]);
const TierUsedSchema = z.enum(["none", "tier1", "tier2"]);
const VerdictKindSchema = z.enum(VERDICT_KINDS);
const ActionStatusSchema = z.enum([
  "kept",
  "shadow_would_move",
  "moved",
  "undone",
  "rescued",
]);
const AliasClassSchema = z.enum([
  "public_contact",
  "auth_only_magnet",
  "service_dedicated",
  "legacy_account",
  "unknown",
]);
const RuleKindSchema = z.enum([
  "allowlist",
  "blocklist",
  "alias_quarantine",
  "llm_prompt",
]);
const RuleActionSchema = z.enum(["keep", "move_spam", "escalate"]);
const FeedbackKindSchema = z.enum(["false_positive", "false_negative"]);
const AbuseReportChannelSchema = z.enum(["spamcop", "esp_abuse", "abuseipdb"]);
const AbuseReportStatusSchema = z.enum(["sent", "failed"]);
const ObfuscationFlagSchema = z.enum([
  "variation_selectors",
  "unicode_tags",
  "bidi_overrides",
  "excessive_invisible_joiners",
  "mixed_script_confusables",
]);

function parseStringArrayJson(raw: string): readonly string[] {
  const parsed: unknown = JSON.parse(raw);
  return z.array(z.string()).parse(parsed);
}

function parseObfuscationFlagsJson(raw: string): readonly ObfuscationFlag[] {
  const parsed: unknown = JSON.parse(raw);
  return z.array(ObfuscationFlagSchema).parse(parsed);
}

export function mapAccountPolicy(
  row: PrismaAccountPolicy,
): AccountPolicyRecord {
  return {
    accountId: row.accountId,
    emailAddress: row.emailAddress,
    provider: row.provider,
    mode: AccountModeSchema.parse(row.mode),
    targetFolder: row.targetFolder,
    useNativeSpamFolder: row.useNativeSpamFolder,
    recruitingPolicy: SpecialCategoryPolicySchema.parse(row.recruitingPolicy),
    referralPolicy: SpecialCategoryPolicySchema.parse(row.referralPolicy),
    filterMarketing: row.filterMarketing,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapVerdict(row: PrismaVerdict): VerdictRecord {
  return {
    id: row.id,
    accountId: row.accountId,
    mailboxMessageId: row.mailboxMessageId,
    mailboxEventSeq: row.mailboxEventSeq,
    stage: PipelineStageSchema.parse(row.stage),
    tierUsed: TierUsedSchema.parse(row.tierUsed),
    verdict: VerdictKindSchema.parse(row.verdict),
    confidence: row.confidence,
    category: row.category,
    reason: row.reason,
    modelId: row.modelId,
    actionStatus: ActionStatusSchema.parse(row.actionStatus),
    targetFolder: row.targetFolder,
    mailboxActionId: row.mailboxActionId,
    aliasClass: AliasClassSchema.parse(row.aliasClass),
    deliveredTo: row.deliveredTo,
    fromAddress: row.fromAddress,
    subject: row.subject,
    excerptText: row.excerptText,
    pitchIndicators: parseStringArrayJson(row.pitchIndicatorsJson),
    obfuscationFlags: parseObfuscationFlagsJson(row.obfuscationFlagsJson),
    authSummary: row.authSummary,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapRule(row: PrismaRule): RuleRecord {
  return {
    id: row.id,
    kind: RuleKindSchema.parse(row.kind),
    scopeAccountId: row.scopeAccountId,
    matchField: row.matchField,
    matchValue: row.matchValue,
    promptText: row.promptText,
    action: RuleActionSchema.parse(row.action),
    enabled: row.enabled,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

export function mapFeedback(row: PrismaFeedbackEvent): FeedbackEventRecord {
  return {
    id: row.id,
    verdictId: row.verdictId,
    mailboxMessageId: row.mailboxMessageId,
    accountId: row.accountId,
    kind: FeedbackKindSchema.parse(row.kind),
    source: row.source,
    fromAddress: row.fromAddress,
    subject: row.subject,
    notes: row.notes,
    createdAt: row.createdAt,
  };
}

export function mapAliasStats(row: PrismaAliasStats): AliasStatsRecord {
  return {
    id: row.id,
    accountId: row.accountId,
    deliveredTo: row.deliveredTo,
    totalCount: row.totalCount,
    spamCount: row.spamCount,
    rescuedCount: row.rescuedCount,
    lastSeenAt: row.lastSeenAt,
  };
}

function buildPolicyCoreUpdate(policy: UpsertAccountPolicyInput) {
  return {
    ...(policy.emailAddress === undefined
      ? {}
      : { emailAddress: policy.emailAddress }),
    ...(policy.provider === undefined ? {} : { provider: policy.provider }),
    ...(policy.mode === undefined ? {} : { mode: policy.mode }),
    ...(policy.targetFolder === undefined
      ? {}
      : { targetFolder: policy.targetFolder }),
    ...(policy.useNativeSpamFolder === undefined
      ? {}
      : { useNativeSpamFolder: policy.useNativeSpamFolder }),
  };
}

function buildPolicyFilterUpdate(policy: UpsertAccountPolicyInput) {
  return {
    ...(policy.recruitingPolicy === undefined
      ? {}
      : { recruitingPolicy: policy.recruitingPolicy }),
    ...(policy.referralPolicy === undefined
      ? {}
      : { referralPolicy: policy.referralPolicy }),
    ...(policy.filterMarketing === undefined
      ? {}
      : { filterMarketing: policy.filterMarketing }),
  };
}

export function buildAccountPolicyUpsertPayloads(
  policy: UpsertAccountPolicyInput,
) {
  const identityDefaults = {
    ...(policy.emailAddress === undefined
      ? {}
      : { emailAddress: policy.emailAddress }),
    ...(policy.provider === undefined ? {} : { provider: policy.provider }),
  };
  const defaults = defaultAccountPolicy(policy.accountId, identityDefaults);
  const update = {
    ...buildPolicyCoreUpdate(policy),
    ...buildPolicyFilterUpdate(policy),
  };
  return {
    create: { ...defaults, ...update },
    update,
  };
}

export function buildVerdictWritePayload(verdict: SaveVerdictInput) {
  return {
    accountId: verdict.accountId,
    mailboxMessageId: verdict.mailboxMessageId,
    mailboxEventSeq: verdict.mailboxEventSeq,
    stage: verdict.stage,
    tierUsed: verdict.tierUsed,
    verdict: verdict.verdict,
    confidence: verdict.confidence,
    category: verdict.category,
    reason: verdict.reason,
    modelId: verdict.modelId,
    actionStatus: verdict.actionStatus,
    targetFolder: verdict.targetFolder,
    mailboxActionId: verdict.mailboxActionId,
    aliasClass: verdict.aliasClass,
    deliveredTo: verdict.deliveredTo,
    fromAddress: verdict.fromAddress,
    subject: verdict.subject,
    excerptText: verdict.excerptText,
    pitchIndicatorsJson: JSON.stringify(verdict.pitchIndicators),
    obfuscationFlagsJson: JSON.stringify(verdict.obfuscationFlags),
    authSummary: verdict.authSummary,
  };
}

export function buildVerdictActionPatch(patch: VerdictActionPatch) {
  return {
    ...(patch.actionStatus === undefined
      ? {}
      : { actionStatus: patch.actionStatus }),
    ...(patch.targetFolder === undefined
      ? {}
      : { targetFolder: patch.targetFolder }),
    ...(patch.mailboxActionId === undefined
      ? {}
      : { mailboxActionId: patch.mailboxActionId }),
  };
}

export function mapTrainingLabel(
  row: PrismaTrainingLabel,
): TrainingLabelRecord {
  return {
    id: row.id,
    verdictId: row.verdictId,
    mailboxMessageId: row.mailboxMessageId,
    accountId: row.accountId,
    trueVerdict: VerdictKindSchema.parse(row.trueVerdict),
    predictedVerdict:
      row.predictedVerdict === null
        ? null
        : VerdictKindSchema.parse(row.predictedVerdict),
    predictedConfidence: row.predictedConfidence,
    wasCorrection: row.wasCorrection,
    fromAddress: row.fromAddress,
    subject: row.subject,
    deliveredTo: row.deliveredTo,
    excerptText: row.excerptText,
    s3RawKey: row.s3RawKey,
    notes: row.notes,
    labeledBy: row.labeledBy,
    labeledAt: row.labeledAt,
  };
}

export function mapAbuseReport(row: PrismaAbuseReport): AbuseReportRecord {
  return {
    id: row.id,
    verdictId: row.verdictId,
    mailboxMessageId: row.mailboxMessageId,
    accountId: row.accountId,
    channel: AbuseReportChannelSchema.parse(row.channel),
    recipient: row.recipient,
    status: AbuseReportStatusSchema.parse(row.status),
    externalId: row.externalId,
    error: row.error,
    reportedAt: row.reportedAt,
  };
}
