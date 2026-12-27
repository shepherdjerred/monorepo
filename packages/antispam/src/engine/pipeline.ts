import { evaluateStage0Safety } from "./stage0-safety.ts";
import { evaluateStage1Signals } from "./stage1-signals.ts";
import { classifyStage2 } from "./stage2-classifier.ts";
import type {
  AccountPolicyConfig,
  ActionStatus,
  FeedbackKind,
  IncomingEmail,
  MailboxActionPort,
  PipelineContext,
  PipelineRuntimeFlags,
  PipelineVerdict,
  VerdictKind,
} from "./types.ts";

type RoutingDecision = {
  readonly shouldMove: boolean;
  readonly targetFolder: string | null;
};

type Stage3RoutingInput = {
  readonly email: IncomingEmail;
  readonly verdict: VerdictKind;
  readonly confidence: number;
  readonly reason: string;
  readonly flags: PipelineRuntimeFlags;
  readonly policy: AccountPolicyConfig;
  readonly actions: MailboxActionPort;
};

function resolveRoutingDecision(
  verdict: VerdictKind,
  confidence: number,
  confidenceThreshold: number,
  policy: AccountPolicyConfig,
): RoutingDecision {
  if (verdict === "ham" || verdict === "uncertain") {
    return { shouldMove: false, targetFolder: null };
  }

  if (confidence < confidenceThreshold) {
    return { shouldMove: false, targetFolder: null };
  }

  switch (verdict) {
    case "phishing":
    case "traditional_spam":
    case "llm_cold_outreach": {
      return { shouldMove: true, targetFolder: policy.targetFolder };
    }
    case "unwanted_marketing": {
      if (!policy.filterMarketing) {
        return { shouldMove: false, targetFolder: null };
      }
      return { shouldMove: true, targetFolder: policy.targetFolder };
    }
    case "human_recruiting": {
      if (policy.recruitingPolicy === "keep_inbox") {
        return { shouldMove: false, targetFolder: null };
      }
      if (policy.recruitingPolicy === "separate_folder") {
        return { shouldMove: true, targetFolder: "Recruiting" };
      }
      return { shouldMove: true, targetFolder: policy.targetFolder };
    }
    case "referral_request": {
      if (policy.referralPolicy === "keep_inbox") {
        return { shouldMove: false, targetFolder: null };
      }
      if (policy.referralPolicy === "separate_folder") {
        return { shouldMove: true, targetFolder: "Referrals" };
      }
      return { shouldMove: true, targetFolder: policy.targetFolder };
    }
  }
}

async function applyStage3Routing(input: Stage3RoutingInput): Promise<{
  readonly actionStatus: ActionStatus;
  readonly targetFolder: string | null;
  readonly mailboxActionId: string | null;
}> {
  const decision = resolveRoutingDecision(
    input.verdict,
    input.confidence,
    input.flags.confidenceThreshold,
    input.policy,
  );

  if (!decision.shouldMove || decision.targetFolder === null) {
    return {
      actionStatus: "kept",
      targetFolder: null,
      mailboxActionId: null,
    };
  }

  if (input.flags.mode === "shadow" || input.policy.mode !== "active") {
    return {
      actionStatus: "shadow_would_move",
      targetFolder: decision.targetFolder,
      mailboxActionId: null,
    };
  }

  const moveResult = await input.actions.moveMessage({
    idempotencyKey: `antispam:v1:${input.email.id}`,
    accountId: input.email.accountId,
    messageId: input.email.id,
    targetFolder: decision.targetFolder,
    reason: input.reason,
  });

  return {
    actionStatus: "moved",
    targetFolder: decision.targetFolder,
    mailboxActionId: moveResult.actionId,
  };
}

/**
 * Runs the full Stage 0 -> Stage 1 -> Stage 2 -> Stage 3 anti-spam pipeline.
 */
export async function classifyAndRouteEmail(
  email: IncomingEmail,
  flags: PipelineRuntimeFlags,
  ctx: PipelineContext,
  actions: MailboxActionPort,
): Promise<PipelineVerdict> {
  const stage1 = await evaluateStage1Signals(email, ctx);

  // Stage 0: Verified safety bypass
  const stage0 = await evaluateStage0Safety(email, ctx);
  if (stage0.bypassed) {
    return {
      accountId: email.accountId,
      mailboxMessageId: email.id,
      mailboxEventSeq: email.eventSeq,
      stage: "stage0_bypass",
      tierUsed: "none",
      verdict: "ham",
      confidence: 1,
      category: stage0.reason,
      reason: stage0.detail,
      modelId: null,
      actionStatus: stage0.reason === "rescued" ? "rescued" : "kept",
      targetFolder: null,
      mailboxActionId: null,
      aliasClass: stage1.aliasClass,
      deliveredTo: stage1.deliveredToNormalized,
      fromAddress: email.fromAddress,
      subject: email.subject,
      excerptText: email.excerptText ?? null,
      pitchIndicators: [],
      obfuscationFlags: stage1.obfuscation.flags,
      authSummary: stage1.auth.summary,
      sprayFingerprint: stage1.sprayFingerprint,
      crossAliasSpray: stage1.crossAliasSpray,
    };
  }

  // Stage 1: Deterministic rule match (keep or move_spam)
  if (stage1.matchedRule !== null && stage1.matchedRule.action !== "escalate") {
    const isKeep = stage1.matchedRule.action === "keep";
    const verdict: VerdictKind = isKeep ? "ham" : "traditional_spam";
    const routing = isKeep
      ? {
          actionStatus: "kept" as const,
          targetFolder: null,
          mailboxActionId: null,
        }
      : await applyStage3Routing({
          email,
          verdict,
          confidence: 1,
          reason: stage1.matchedRule.reason,
          flags,
          policy: ctx.accountPolicy,
          actions,
        });

    return {
      accountId: email.accountId,
      mailboxMessageId: email.id,
      mailboxEventSeq: email.eventSeq,
      stage: "stage1_rule",
      tierUsed: "none",
      verdict,
      confidence: 1,
      category: stage1.matchedRule.kind,
      reason: stage1.matchedRule.reason,
      modelId: null,
      actionStatus: routing.actionStatus,
      targetFolder: routing.targetFolder,
      mailboxActionId: routing.mailboxActionId,
      aliasClass: stage1.aliasClass,
      deliveredTo: stage1.deliveredToNormalized,
      fromAddress: email.fromAddress,
      subject: email.subject,
      excerptText: email.excerptText ?? null,
      pitchIndicators: [],
      obfuscationFlags: stage1.obfuscation.flags,
      authSummary: stage1.auth.summary,
      sprayFingerprint: stage1.sprayFingerprint,
      crossAliasSpray: stage1.crossAliasSpray,
    };
  }

  // Stage 2: Two-tier LLM classifier
  const { classifyWithModel } = ctx;
  if (classifyWithModel === undefined) {
    throw new Error(
      "classifyAndRouteEmail requires ctx.classifyWithModel for Stage 2 classification",
    );
  }

  const stage2 = await classifyStage2({
    email,
    stage1,
    flags,
    ctx,
    classifyWithModel,
  });

  // Stage 3: Policy-gated routing (move-only, never delete)
  const routing = await applyStage3Routing({
    email,
    verdict: stage2.verdict.verdict,
    confidence: stage2.verdict.confidence,
    reason: stage2.verdict.reason,
    flags,
    policy: ctx.accountPolicy,
    actions,
  });

  return {
    accountId: email.accountId,
    mailboxMessageId: email.id,
    mailboxEventSeq: email.eventSeq,
    stage: stage2.tierUsed === "tier2" ? "stage2_tier2" : "stage2_tier1",
    tierUsed: stage2.tierUsed,
    verdict: stage2.verdict.verdict,
    confidence: stage2.verdict.confidence,
    category: stage2.verdict.category,
    reason: stage2.verdict.reason,
    modelId: stage2.modelId,
    actionStatus: routing.actionStatus,
    targetFolder: routing.targetFolder,
    mailboxActionId: routing.mailboxActionId,
    aliasClass: stage1.aliasClass,
    deliveredTo: stage1.deliveredToNormalized,
    fromAddress: email.fromAddress,
    subject: email.subject,
    excerptText: email.excerptText ?? null,
    pitchIndicators: stage2.verdict.pitchIndicators,
    obfuscationFlags: stage1.obfuscation.flags,
    authSummary: stage1.auth.summary,
    sprayFingerprint: stage1.sprayFingerprint,
    crossAliasSpray: stage1.crossAliasSpray,
  };
}

const DEFAULT_SPAM_FOLDERS = new Set([
  "suspected spam",
  "spam",
  "junk",
  "junk email",
  "[gmail]/spam",
]);

function normalizeFolder(folderPath: string): string {
  return folderPath.trim().toLowerCase();
}

function isSpamFolder(
  folderPath: string,
  targetSpamFolder: string | undefined,
): boolean {
  const normalized = normalizeFolder(folderPath);
  if (DEFAULT_SPAM_FOLDERS.has(normalized)) {
    return true;
  }
  if (
    targetSpamFolder !== undefined &&
    normalized === normalizeFolder(targetSpamFolder)
  ) {
    return true;
  }
  return false;
}

function isInboxFolder(folderPath: string): boolean {
  return normalizeFolder(folderPath) === "inbox";
}

/**
 * Classifies a user-initiated folder move as a false positive (rescued from spam to INBOX)
 * or false negative (moved from INBOX to spam), or null if unrelated.
 */
export function classifyFeedbackFromMove(input: {
  readonly fromFolderPath: string;
  readonly toFolderPath: string;
  readonly targetSpamFolder?: string | undefined;
}): FeedbackKind | null {
  const fromSpam = isSpamFolder(input.fromFolderPath, input.targetSpamFolder);
  const toSpam = isSpamFolder(input.toFolderPath, input.targetSpamFolder);
  const fromInbox = isInboxFolder(input.fromFolderPath);
  const toInbox = isInboxFolder(input.toFolderPath);

  if (fromSpam && toInbox) {
    return "false_positive";
  }
  if (fromInbox && toSpam) {
    return "false_negative";
  }
  return null;
}
