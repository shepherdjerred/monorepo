import type { inferRouterOutputs } from "@trpc/server";
import { z } from "zod";
import type { PickerOption, Severity } from "@shepherdjerred/console-ui";
import type { AppRouter } from "@shepherdjerred/antispam/router.ts";

type RouterOutputs = inferRouterOutputs<AppRouter>;
export type OverviewOutput = RouterOutputs["overview"];
export type VerdictItem = RouterOutputs["verdicts"]["list"][number];
export type RuleItem = RouterOutputs["rules"]["list"][number];
export type AccountPolicyItem = RouterOutputs["accounts"]["list"][number];
export type AliasStatsItem = RouterOutputs["aliases"]["list"][number];

export const VERDICT_FILTER_VALUES = [
  "all",
  "llm_cold_outreach",
  "phishing",
  "traditional_spam",
  "human_recruiting",
  "referral_request",
  "unwanted_marketing",
  "ham",
  "uncertain",
] as const;

export const LABEL_VERDICT_VALUES = [
  "ham",
  "llm_cold_outreach",
  "traditional_spam",
  "phishing",
  "human_recruiting",
  "referral_request",
  "unwanted_marketing",
  "uncertain",
] as const;

export const LabelVerdictSchema = z.enum(LABEL_VERDICT_VALUES);
export type LabelVerdictValue = z.infer<typeof LabelVerdictSchema>;

export const VerdictFilterSchema = z.enum(VERDICT_FILTER_VALUES);
export type VerdictFilterValue = z.infer<typeof VerdictFilterSchema>;

export const ACTION_STATUS_FILTER_VALUES = [
  "all",
  "shadow_would_move",
  "moved",
  "kept",
  "rescued",
  "undone",
] as const;

export const ActionStatusFilterSchema = z.enum(ACTION_STATUS_FILTER_VALUES);
export type ActionStatusFilterValue = z.infer<typeof ActionStatusFilterSchema>;

export const AccountModeSchema = z.enum(["disabled", "shadow", "active"]);
export type AccountModeValue = z.infer<typeof AccountModeSchema>;

export const SpecialPolicySchema = z.enum([
  "keep_inbox",
  "separate_folder",
  "suspected_spam",
]);
export type SpecialPolicyValue = z.infer<typeof SpecialPolicySchema>;

export const RuleKindSchema = z.enum([
  "allowlist",
  "blocklist",
  "alias_quarantine",
  "llm_prompt",
]);
export type RuleKindValue = z.infer<typeof RuleKindSchema>;

export const RuleActionSchema = z.enum(["keep", "move_spam", "escalate"]);
export type RuleActionValue = z.infer<typeof RuleActionSchema>;

export const VERDICT_FILTER_OPTIONS: readonly PickerOption[] = [
  { value: "all", label: "All verdicts" },
  { value: "llm_cold_outreach", label: "LLM cold outreach" },
  { value: "phishing", label: "Phishing" },
  { value: "traditional_spam", label: "Traditional spam" },
  { value: "human_recruiting", label: "Human recruiting" },
  { value: "referral_request", label: "Referral request" },
  { value: "unwanted_marketing", label: "Unwanted marketing" },
  { value: "ham", label: "Ham" },
  { value: "uncertain", label: "Uncertain" },
];

export const LABEL_VERDICT_OPTIONS: readonly PickerOption[] =
  VERDICT_FILTER_OPTIONS.filter((opt) => opt.value !== "all");

export const SPAM_DESTINATION_OPTIONS: readonly PickerOption[] = [
  { value: "native", label: "Native Spam" },
  { value: "custom", label: "Suspected Spam" },
];

export const ACTION_STATUS_FILTER_OPTIONS: readonly PickerOption[] = [
  { value: "all", label: "All statuses" },
  { value: "shadow_would_move", label: "Shadow would move" },
  { value: "moved", label: "Moved" },
  { value: "kept", label: "Kept" },
  { value: "rescued", label: "Rescued" },
  { value: "undone", label: "Undone" },
];

export const ACCOUNT_MODE_OPTIONS: readonly PickerOption[] = [
  { value: "disabled", label: "Disabled" },
  { value: "shadow", label: "Shadow" },
  { value: "active", label: "Active" },
];

export const SPECIAL_POLICY_OPTIONS: readonly PickerOption[] = [
  { value: "keep_inbox", label: "Keep in inbox" },
  { value: "separate_folder", label: "Separate folder" },
  { value: "suspected_spam", label: "Suspected spam" },
];

export const RULE_KIND_OPTIONS: readonly PickerOption[] = [
  { value: "allowlist", label: "Allowlist" },
  { value: "blocklist", label: "Blocklist" },
  { value: "alias_quarantine", label: "Alias quarantine" },
  { value: "llm_prompt", label: "LLM prompt rule" },
];

export const RULE_ACTION_OPTIONS: readonly PickerOption[] = [
  { value: "keep", label: "Keep" },
  { value: "move_spam", label: "Move to spam" },
  { value: "escalate", label: "Escalate" },
];

export const MATCH_FIELD_OPTIONS: readonly PickerOption[] = [
  { value: "from_address", label: "From address" },
  { value: "from_domain", label: "From domain" },
  { value: "delivered_to", label: "Delivered-To alias" },
  { value: "subject", label: "Subject" },
];

const VERDICT_LABELS: Readonly<Record<string, string>> = {
  llm_cold_outreach: "LLM cold outreach",
  phishing: "Phishing",
  traditional_spam: "Traditional spam",
  human_recruiting: "Human recruiting",
  referral_request: "Referral request",
  unwanted_marketing: "Unwanted marketing",
  ham: "Ham",
  uncertain: "Uncertain",
};

const ACTION_STATUS_LABELS: Readonly<Record<string, string>> = {
  shadow_would_move: "Shadow would move",
  moved: "Moved",
  kept: "Kept",
  rescued: "Rescued",
  undone: "Undone",
};

const ALIAS_CLASS_LABELS: Readonly<Record<string, string>> = {
  public_contact: "Public contact",
  auth_only_magnet: "Auth-only magnet",
  service_dedicated: "Service dedicated",
  legacy_account: "Legacy account",
  unknown: "Unknown alias",
};

const RULE_KIND_LABELS: Readonly<Record<string, string>> = {
  allowlist: "Allowlist",
  blocklist: "Blocklist",
  alias_quarantine: "Alias quarantine",
  llm_prompt: "LLM prompt",
};

const RULE_ACTION_LABELS: Readonly<Record<string, string>> = {
  keep: "Keep",
  move_spam: "Move spam",
  escalate: "Escalate",
};

export function formatVerdictLabel(verdict: string): string {
  return VERDICT_LABELS[verdict] ?? verdict;
}

export function verdictSeverity(verdict: string): Severity {
  switch (verdict) {
    case "phishing":
    case "traditional_spam":
    case "llm_cold_outreach":
      return "error";
    case "unwanted_marketing":
    case "uncertain":
      return "warning";
    case "human_recruiting":
    case "referral_request":
      return "info";
    case "ham":
      return "ok";
    default:
      return "unknown";
  }
}

export function formatActionStatusLabel(status: string): string {
  return ACTION_STATUS_LABELS[status] ?? status;
}

export function actionStatusSeverity(status: string): Severity {
  switch (status) {
    case "moved":
      return "error";
    case "shadow_would_move":
      return "warning";
    case "rescued":
    case "undone":
      return "info";
    case "kept":
      return "ok";
    default:
      return "unknown";
  }
}

export function formatAliasClassLabel(aliasClass: string): string {
  return ALIAS_CLASS_LABELS[aliasClass] ?? aliasClass;
}

export function aliasClassSeverity(aliasClass: string): Severity {
  switch (aliasClass) {
    case "auth_only_magnet":
      return "warning";
    case "public_contact":
      return "info";
    case "service_dedicated":
      return "ok";
    default:
      return "unknown";
  }
}

export function formatRuleKindLabel(kind: string): string {
  return RULE_KIND_LABELS[kind] ?? kind;
}

export function ruleKindSeverity(kind: string): Severity {
  switch (kind) {
    case "allowlist":
      return "ok";
    case "blocklist":
    case "alias_quarantine":
      return "error";
    case "llm_prompt":
      return "info";
    default:
      return "unknown";
  }
}

export function formatRuleActionLabel(action: string): string {
  return RULE_ACTION_LABELS[action] ?? action;
}

export function modeSeverity(mode: string): Severity {
  switch (mode) {
    case "active":
      return "ok";
    case "shadow":
      return "warning";
    case "disabled":
      return "unknown";
    default:
      return "unknown";
  }
}

export function spamRatioSeverity(ratio: number): Severity {
  if (ratio >= 0.5) return "error";
  if (ratio >= 0.2) return "warning";
  return "ok";
}

const PROVIDER_LABELS: Readonly<Record<string, string>> = {
  fastmail: "Fastmail",
  gmail: "Gmail",
  outlook_live: "Outlook / Live",
  outlook_m365: "Microsoft 365",
  imap: "IMAP",
};

export function formatProviderLabel(provider: string): string {
  return PROVIDER_LABELS[provider] ?? provider;
}

export function isReportableVerdict(verdict: string): boolean {
  return (
    verdict === "traditional_spam" ||
    verdict === "phishing" ||
    verdict === "llm_cold_outreach"
  );
}

export function canActOnVerdict(actionStatus: string): boolean {
  return actionStatus === "moved" || actionStatus === "shadow_would_move";
}

export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
