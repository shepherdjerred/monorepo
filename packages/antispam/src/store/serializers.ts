import type {
  AbuseReportRecord,
  AccountPolicyRecord,
  AliasStatsRecord,
  RuleRecord,
  TrainingLabelRecord,
  VerdictRecord,
} from "./repository.ts";

export function serializeVerdict(record: VerdictRecord) {
  return {
    id: record.id,
    accountId: record.accountId,
    mailboxMessageId: record.mailboxMessageId,
    mailboxEventSeq: record.mailboxEventSeq.toString(),
    stage: record.stage,
    tierUsed: record.tierUsed,
    verdict: record.verdict,
    confidence: record.confidence,
    category: record.category,
    reason: record.reason,
    modelId: record.modelId,
    actionStatus: record.actionStatus,
    targetFolder: record.targetFolder,
    mailboxActionId: record.mailboxActionId,
    aliasClass: record.aliasClass,
    deliveredTo: record.deliveredTo,
    fromAddress: record.fromAddress,
    subject: record.subject,
    excerptText: record.excerptText,
    pitchIndicators: [...record.pitchIndicators],
    obfuscationFlags: [...record.obfuscationFlags],
    authSummary: record.authSummary,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function serializeRule(record: RuleRecord) {
  return {
    id: record.id,
    kind: record.kind,
    scopeAccountId: record.scopeAccountId ?? null,
    matchField: record.matchField ?? null,
    matchValue: record.matchValue ?? null,
    promptText: record.promptText ?? null,
    action: record.action,
    enabled: record.enabled,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function serializeAccountPolicy(record: AccountPolicyRecord) {
  return {
    accountId: record.accountId,
    emailAddress: record.emailAddress,
    provider: record.provider,
    mode: record.mode,
    targetFolder: record.targetFolder,
    useNativeSpamFolder: record.useNativeSpamFolder,
    recruitingPolicy: record.recruitingPolicy,
    referralPolicy: record.referralPolicy,
    filterMarketing: record.filterMarketing,
    createdAt: record.createdAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(),
  };
}

export function serializeTrainingLabel(record: TrainingLabelRecord) {
  return {
    id: record.id,
    verdictId: record.verdictId,
    mailboxMessageId: record.mailboxMessageId,
    accountId: record.accountId,
    trueVerdict: record.trueVerdict,
    predictedVerdict: record.predictedVerdict,
    predictedConfidence: record.predictedConfidence,
    wasCorrection: record.wasCorrection,
    fromAddress: record.fromAddress,
    subject: record.subject,
    deliveredTo: record.deliveredTo,
    excerptText: record.excerptText,
    s3RawKey: record.s3RawKey,
    notes: record.notes,
    labeledBy: record.labeledBy,
    labeledAt: record.labeledAt.toISOString(),
  };
}

export function serializeAbuseReport(record: AbuseReportRecord) {
  return {
    id: record.id,
    verdictId: record.verdictId,
    mailboxMessageId: record.mailboxMessageId,
    accountId: record.accountId,
    channel: record.channel,
    recipient: record.recipient,
    status: record.status,
    externalId: record.externalId,
    error: record.error,
    reportedAt: record.reportedAt.toISOString(),
  };
}

export function serializeAliasStats(record: AliasStatsRecord) {
  return {
    id: record.id,
    accountId: record.accountId,
    deliveredTo: record.deliveredTo,
    totalCount: record.totalCount,
    spamCount: record.spamCount,
    rescuedCount: record.rescuedCount,
    lastSeenAt: record.lastSeenAt.toISOString(),
  };
}
