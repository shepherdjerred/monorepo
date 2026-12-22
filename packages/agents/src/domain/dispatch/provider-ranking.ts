import type {
  DispatchProvider,
  DispatchProviderChoice,
  ProviderQuotaSnapshot,
  TaskTier,
} from "@shepherdjerred/agent-identity/dispatch-contract";

export type TaskClassificationSignals = {
  readonly effort?: string | null | undefined;
  readonly kind?: string | null | undefined;
  readonly labels?: readonly string[] | undefined;
  readonly title?: string | null | undefined;
  readonly description?: string | null | undefined;
};

export type RankedProvider = {
  readonly provider: DispatchProvider;
  readonly score: number;
  readonly remainingPct: number;
  readonly tierWeight: number;
  readonly urgencyMultiplier: number;
  readonly quota: ProviderQuotaSnapshot;
};

export type RankProvidersResult = {
  readonly tier: TaskTier;
  readonly selected: DispatchProvider | null;
  readonly reason: string;
  readonly ranked: readonly RankedProvider[];
};

const TIER_WEIGHTS: Readonly<
  Record<TaskTier, Readonly<Record<DispatchProvider, number>>>
> = {
  complex_design: {
    "claude-code": 1.6,
    codex: 1.15,
    antigravity: 0.95,
    grok: 0.45,
    muse: 0.45,
  },
  standard: {
    codex: 1.35,
    antigravity: 1.15,
    "claude-code": 1,
    grok: 0.75,
    muse: 0.7,
  },
  straightforward: {
    grok: 1.45,
    muse: 1.4,
    codex: 1.05,
    antigravity: 1,
    "claude-code": 0.65,
  },
};

const COMPLEX_DESIGN_PATTERN =
  /\b(?:design|ui|ux|architect(?:ure|ural)?|mockup|wireframe|rfc|major\s+refactor|redesign)\b/iu;

const STRAIGHTFORWARD_PATTERN =
  /\b(?:docs?|documentation|chore|typo|copy|bump|config\s+tweak|config-tweak|rename)\b/iu;

const STRAIGHTFORWARD_KINDS = new Set(["docs", "chore", "typo", "copy"]);

const MIN_URGENCY = 0.85;
const MAX_URGENCY = 1.5;
const SHORT_WINDOW_HOURS = 2;
const DAY_WINDOW_HOURS = 24;
const FAR_RESET_HOURS = 72;

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function combinedSignalText(signals: TaskClassificationSignals): string {
  const parts: string[] = [];
  if (signals.kind !== undefined && signals.kind !== null) {
    parts.push(signals.kind);
  }
  if (signals.labels !== undefined && signals.labels.length > 0) {
    parts.push(signals.labels.join(" "));
  }
  if (signals.title !== undefined && signals.title !== null) {
    parts.push(signals.title);
  }
  if (signals.description !== undefined && signals.description !== null) {
    parts.push(signals.description);
  }
  return parts.join(" ");
}

export function classifyTaskTier(signals: TaskClassificationSignals): TaskTier {
  const effort = signals.effort?.trim().toLowerCase() ?? "";
  if (effort === "l" || effort === "xl") {
    return "complex_design";
  }

  const text = combinedSignalText(signals);
  if (COMPLEX_DESIGN_PATTERN.test(text)) {
    return "complex_design";
  }

  const kind = signals.kind?.trim().toLowerCase() ?? "";
  if (
    effort === "xs" ||
    STRAIGHTFORWARD_KINDS.has(kind) ||
    STRAIGHTFORWARD_PATTERN.test(text)
  ) {
    return "straightforward";
  }

  return "standard";
}

export function computeResetUrgencyMultiplier(
  remainingPct: number,
  resetsAt: string | null,
  now: Date,
): number {
  if (resetsAt === null) return 1;
  const resetMs = Date.parse(resetsAt);
  if (Number.isNaN(resetMs)) return 1;

  const hoursLeft = (resetMs - now.getTime()) / 3_600_000;
  if (hoursLeft <= 0) return 1;

  const remainingFraction = clamp(remainingPct / 100, 0, 1);

  if (hoursLeft <= SHORT_WINDOW_HOURS) {
    const urgencyFactor = 0.6 + 0.4 * (1 - hoursLeft / SHORT_WINDOW_HOURS);
    return clamp(
      1 + 0.5 * remainingFraction * urgencyFactor,
      MIN_URGENCY,
      MAX_URGENCY,
    );
  }

  if (hoursLeft <= DAY_WINDOW_HOURS) {
    const span = DAY_WINDOW_HOURS - SHORT_WINDOW_HOURS;
    const urgencyFactor = 0.6 * (1 - (hoursLeft - SHORT_WINDOW_HOURS) / span);
    return clamp(
      1 + 0.5 * remainingFraction * urgencyFactor,
      MIN_URGENCY,
      MAX_URGENCY,
    );
  }

  if (hoursLeft > FAR_RESET_HOURS && remainingFraction < 0.35) {
    const scarcity = 1 - remainingFraction / 0.35;
    return clamp(1 - 0.15 * scarcity, MIN_URGENCY, MAX_URGENCY);
  }

  return 1;
}

export function isProviderExhausted(quota: ProviderQuotaSnapshot): boolean {
  if (quota.exhausted || quota.remainingPct <= 0) return true;
  if (quota.fiveHourUsedPct !== null && quota.fiveHourUsedPct >= 90) {
    return true;
  }
  return quota.weeklyUsedPct !== null && quota.weeklyUsedPct >= 100;
}

function scoreProvider(
  quota: ProviderQuotaSnapshot,
  tier: TaskTier,
  now: Date,
): RankedProvider {
  const tierWeight = TIER_WEIGHTS[tier][quota.provider];
  const urgencyMultiplier = computeResetUrgencyMultiplier(
    quota.remainingPct,
    quota.resetsAt,
    now,
  );
  const score = quota.remainingPct * tierWeight * urgencyMultiplier;
  return {
    provider: quota.provider,
    score,
    remainingPct: quota.remainingPct,
    tierWeight,
    urgencyMultiplier,
    quota,
  };
}

function compareRanked(left: RankedProvider, right: RankedProvider): number {
  if (right.score !== left.score) return right.score - left.score;
  if (right.remainingPct !== left.remainingPct) {
    return right.remainingPct - left.remainingPct;
  }
  return left.provider.localeCompare(right.provider);
}

export function rankProviders(
  quotas: readonly ProviderQuotaSnapshot[],
  taskSignals: TaskClassificationSignals,
  explicitChoice: DispatchProviderChoice,
  now: Date,
): RankProvidersResult {
  const tier = classifyTaskTier(taskSignals);
  const ranked = quotas
    .filter((quota) => !isProviderExhausted(quota))
    .map((quota) => scoreProvider(quota, tier, now))
    .toSorted(compareRanked);

  if (explicitChoice !== "auto") {
    const matched = quotas.find((quota) => quota.provider === explicitChoice);
    if (matched === undefined) {
      return {
        tier,
        selected: null,
        reason: `requested_provider_unavailable:${explicitChoice}`,
        ranked,
      };
    }
    if (isProviderExhausted(matched)) {
      return {
        tier,
        selected: null,
        reason: `requested_provider_exhausted:${explicitChoice}`,
        ranked,
      };
    }
    return {
      tier,
      selected: explicitChoice,
      reason: "explicit_provider_choice",
      ranked,
    };
  }

  const top = ranked[0];
  return {
    tier,
    selected: top?.provider ?? null,
    reason:
      top === undefined ? "all_providers_exhausted" : "highest_ranked_provider",
    ranked,
  };
}
