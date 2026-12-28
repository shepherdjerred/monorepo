import {
  SpamVerdictSchema as InnerSpamVerdictSchema,
  VERDICT_KINDS as INNER_VERDICT_KINDS,
  type AccountMode as InnerAccountMode,
  type AccountPolicyConfig as InnerAccountPolicyConfig,
  type ActionStatus as InnerActionStatus,
  type AliasClass as InnerAliasClass,
  type AntispamRule as InnerAntispamRule,
  type AuthStatus as InnerAuthStatus,
  type FeedbackKind as InnerFeedbackKind,
  type FeedbackSample as InnerFeedbackSample,
  type IncomingEmail as InnerIncomingEmail,
  type MailboxActionPort as InnerMailboxActionPort,
  type ModelClassifyFn as InnerModelClassifyFn,
  type ModelClassifyInput as InnerModelClassifyInput,
  type MoveMessageInput as InnerMoveMessageInput,
  type MoveMessageResult as InnerMoveMessageResult,
  type ObfuscationFlag as InnerObfuscationFlag,
  type ObfuscationReport as InnerObfuscationReport,
  type ParsedAuthResults as InnerParsedAuthResults,
  type PipelineContext as InnerPipelineContext,
  type PipelineRuntimeFlags as InnerPipelineRuntimeFlags,
  type PipelineStage as InnerPipelineStage,
  type PipelineVerdict as InnerPipelineVerdict,
  type RuleAction as InnerRuleAction,
  type RuleKind as InnerRuleKind,
  type SpamVerdict as InnerSpamVerdict,
  type SpecialCategoryPolicy as InnerSpecialCategoryPolicy,
  type Stage0BypassReason as InnerStage0BypassReason,
  type Stage0Result as InnerStage0Result,
  type Stage1Result as InnerStage1Result,
  type Stage1RuleMatch as InnerStage1RuleMatch,
  type TierUsed as InnerTierUsed,
  type VerdictKind as InnerVerdictKind,
} from "./types.ts";
import {
  detectUnicodeObfuscation as innerDetectUnicodeObfuscation,
  normalizeObfuscatedText as innerNormalizeObfuscatedText,
} from "./unicode-detector.ts";
import {
  VERIFIED_SERVICE_DOMAINS as INNER_VERIFIED_SERVICE_DOMAINS,
  evaluateStage0Safety as innerEvaluateStage0Safety,
} from "./stage0-safety.ts";
import {
  extractDomain as innerExtractDomain,
  extractEmailAddress as innerExtractEmailAddress,
  getOrganizationalDomain as innerGetOrganizationalDomain,
  isSameOrSubdomain as innerIsSameOrSubdomain,
  parseAuthenticationResults as innerParseAuthenticationResults,
  parseXSpamScore as innerParseXSpamScore,
} from "./header-utils.ts";
import {
  classifyAlias as innerClassifyAlias,
  computeSprayFingerprint as innerComputeSprayFingerprint,
  evaluateStage1Signals as innerEvaluateStage1Signals,
  matchesRule as innerMatchesRule,
} from "./stage1-signals.ts";
import {
  DEFAULT_TIER1_MODEL as INNER_DEFAULT_TIER1_MODEL,
  DEFAULT_TIER2_MODEL as INNER_DEFAULT_TIER2_MODEL,
  buildStage2Prompt as innerBuildStage2Prompt,
  classifyStage2 as innerClassifyStage2,
  createRuntimeModelClassifier as innerCreateRuntimeModelClassifier,
  shouldEscalateTier1ToTier2 as innerShouldEscalateTier1ToTier2,
  shouldStartDirectAtTier2 as innerShouldStartDirectAtTier2,
  type Stage2Input as InnerStage2Input,
  type Stage2Result as InnerStage2Result,
} from "./stage2-classifier.ts";
import {
  classifyAndRouteEmail as innerClassifyAndRouteEmail,
  classifyFeedbackFromMove as innerClassifyFeedbackFromMove,
} from "./pipeline.ts";

type LocalType<T> = Parameters<(value: T) => void>[0];
const passthrough = <T>(value: T): T => value;

export const SpamVerdictSchema = passthrough(InnerSpamVerdictSchema);
export const VERDICT_KINDS = passthrough(INNER_VERDICT_KINDS);
export const VERIFIED_SERVICE_DOMAINS = passthrough(
  INNER_VERIFIED_SERVICE_DOMAINS,
);
export const DEFAULT_TIER1_MODEL: string = passthrough(
  INNER_DEFAULT_TIER1_MODEL,
);
export const DEFAULT_TIER2_MODEL: string = passthrough(
  INNER_DEFAULT_TIER2_MODEL,
);

export type AccountMode = LocalType<InnerAccountMode>;
export type AccountPolicyConfig = LocalType<InnerAccountPolicyConfig>;
export type ActionStatus = LocalType<InnerActionStatus>;
export type AliasClass = LocalType<InnerAliasClass>;
export type AntispamRule = LocalType<InnerAntispamRule>;
export type AuthStatus = LocalType<InnerAuthStatus>;
export type FeedbackKind = LocalType<InnerFeedbackKind>;
export type FeedbackSample = LocalType<InnerFeedbackSample>;
export type IncomingEmail = LocalType<InnerIncomingEmail>;
export type MailboxActionPort = LocalType<InnerMailboxActionPort>;
export type ModelClassifyFn = LocalType<InnerModelClassifyFn>;
export type ModelClassifyInput = LocalType<InnerModelClassifyInput>;
export type MoveMessageInput = LocalType<InnerMoveMessageInput>;
export type MoveMessageResult = LocalType<InnerMoveMessageResult>;
export type ObfuscationFlag = LocalType<InnerObfuscationFlag>;
export type ObfuscationReport = LocalType<InnerObfuscationReport>;
export type ParsedAuthResults = LocalType<InnerParsedAuthResults>;
export type PipelineContext = LocalType<InnerPipelineContext>;
export type PipelineRuntimeFlags = LocalType<InnerPipelineRuntimeFlags>;
export type PipelineStage = LocalType<InnerPipelineStage>;
export type PipelineVerdict = LocalType<InnerPipelineVerdict>;
export type RuleAction = LocalType<InnerRuleAction>;
export type RuleKind = LocalType<InnerRuleKind>;
export type SpamVerdict = LocalType<InnerSpamVerdict>;
export type SpecialCategoryPolicy = LocalType<InnerSpecialCategoryPolicy>;
export type Stage0BypassReason = LocalType<InnerStage0BypassReason>;
export type Stage0Result = LocalType<InnerStage0Result>;
export type Stage1Result = LocalType<InnerStage1Result>;
export type Stage1RuleMatch = LocalType<InnerStage1RuleMatch>;
export type Stage2Input = LocalType<InnerStage2Input>;
export type Stage2Result = LocalType<InnerStage2Result>;
export type TierUsed = LocalType<InnerTierUsed>;
export type VerdictKind = LocalType<InnerVerdictKind>;

export function detectUnicodeObfuscation(
  ...args: Parameters<typeof innerDetectUnicodeObfuscation>
): ReturnType<typeof innerDetectUnicodeObfuscation> {
  return innerDetectUnicodeObfuscation(...args);
}

export function normalizeObfuscatedText(
  ...args: Parameters<typeof innerNormalizeObfuscatedText>
): ReturnType<typeof innerNormalizeObfuscatedText> {
  return innerNormalizeObfuscatedText(...args);
}

export function evaluateStage0Safety(
  ...args: Parameters<typeof innerEvaluateStage0Safety>
): ReturnType<typeof innerEvaluateStage0Safety> {
  return innerEvaluateStage0Safety(...args);
}

export function classifyAlias(
  ...args: Parameters<typeof innerClassifyAlias>
): ReturnType<typeof innerClassifyAlias> {
  return innerClassifyAlias(...args);
}

export function computeSprayFingerprint(
  ...args: Parameters<typeof innerComputeSprayFingerprint>
): ReturnType<typeof innerComputeSprayFingerprint> {
  return innerComputeSprayFingerprint(...args);
}

export function evaluateStage1Signals(
  ...args: Parameters<typeof innerEvaluateStage1Signals>
): ReturnType<typeof innerEvaluateStage1Signals> {
  return innerEvaluateStage1Signals(...args);
}

export function extractDomain(
  ...args: Parameters<typeof innerExtractDomain>
): ReturnType<typeof innerExtractDomain> {
  return innerExtractDomain(...args);
}

export function extractEmailAddress(
  ...args: Parameters<typeof innerExtractEmailAddress>
): ReturnType<typeof innerExtractEmailAddress> {
  return innerExtractEmailAddress(...args);
}

export function getOrganizationalDomain(
  ...args: Parameters<typeof innerGetOrganizationalDomain>
): ReturnType<typeof innerGetOrganizationalDomain> {
  return innerGetOrganizationalDomain(...args);
}

export function isSameOrSubdomain(
  ...args: Parameters<typeof innerIsSameOrSubdomain>
): ReturnType<typeof innerIsSameOrSubdomain> {
  return innerIsSameOrSubdomain(...args);
}

export function matchesRule(
  ...args: Parameters<typeof innerMatchesRule>
): ReturnType<typeof innerMatchesRule> {
  return innerMatchesRule(...args);
}

export function parseAuthenticationResults(
  ...args: Parameters<typeof innerParseAuthenticationResults>
): ReturnType<typeof innerParseAuthenticationResults> {
  return innerParseAuthenticationResults(...args);
}

export function parseXSpamScore(
  ...args: Parameters<typeof innerParseXSpamScore>
): ReturnType<typeof innerParseXSpamScore> {
  return innerParseXSpamScore(...args);
}

export function buildStage2Prompt(
  ...args: Parameters<typeof innerBuildStage2Prompt>
): ReturnType<typeof innerBuildStage2Prompt> {
  return innerBuildStage2Prompt(...args);
}

export function classifyStage2(
  ...args: Parameters<typeof innerClassifyStage2>
): ReturnType<typeof innerClassifyStage2> {
  return innerClassifyStage2(...args);
}

export function createRuntimeModelClassifier(
  ...args: Parameters<typeof innerCreateRuntimeModelClassifier>
): ReturnType<typeof innerCreateRuntimeModelClassifier> {
  return innerCreateRuntimeModelClassifier(...args);
}

export function shouldEscalateTier1ToTier2(
  ...args: Parameters<typeof innerShouldEscalateTier1ToTier2>
): ReturnType<typeof innerShouldEscalateTier1ToTier2> {
  return innerShouldEscalateTier1ToTier2(...args);
}

export function shouldStartDirectAtTier2(
  ...args: Parameters<typeof innerShouldStartDirectAtTier2>
): ReturnType<typeof innerShouldStartDirectAtTier2> {
  return innerShouldStartDirectAtTier2(...args);
}

export function classifyAndRouteEmail(
  ...args: Parameters<typeof innerClassifyAndRouteEmail>
): ReturnType<typeof innerClassifyAndRouteEmail> {
  return innerClassifyAndRouteEmail(...args);
}

export function classifyFeedbackFromMove(
  ...args: Parameters<typeof innerClassifyFeedbackFromMove>
): ReturnType<typeof innerClassifyFeedbackFromMove> {
  return innerClassifyFeedbackFromMove(...args);
}
