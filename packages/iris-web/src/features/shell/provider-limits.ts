import {
  IRIS_PROVIDERS,
  PROVIDER_LABELS,
  formatBudgetSubject,
  formatCompactUsd,
  inferProviderFromModelId,
  type IrisProviderId,
  type IrisProviderLimits,
  type ProviderLimitSnapshot,
} from "@shepherdjerred/iris-protocol/provider-limits";
import type { ModelOption } from "@shepherdjerred/iris-protocol/sessions";

export type ComposerBudgetNotice =
  | {
      readonly kind: "blocked";
      readonly title: string;
      readonly detail: string;
      readonly fallbackModel: ModelOption | null;
      readonly allBlocked: boolean;
    }
  | {
      readonly kind: "warning";
      readonly severity: "warn" | "critical";
      readonly key: string;
      readonly title: string;
      readonly detail: string;
    };

export type TopBarBudgetAlert = {
  readonly tone: "warn" | "danger";
  readonly pillText: string | null;
  readonly tooltip: string;
};

const ONE_DAY_MS = 24 * 60 * 60 * 1000;

export function formatBudgetResetTime(
  iso: string | null,
  nowMs: number = Date.now(),
): string | null {
  if (iso === null) return null;
  const targetMs = Date.parse(iso);
  if (!Number.isFinite(targetMs)) return null;
  const date = new Date(targetMs);
  const delta = targetMs - nowMs;
  if (delta >= -60_000 && delta <= ONE_DAY_MS) {
    return date.toLocaleTimeString([], {
      hour: "numeric",
      minute: "2-digit",
    });
  }
  return date.toLocaleDateString([], { month: "short", day: "numeric" });
}

export function isProviderBlocked(
  provider: IrisProviderId,
  limits: IrisProviderLimits | undefined,
): boolean {
  return limits?.byProvider[provider].status === "blocked";
}

function resolveSelectedProvider(
  model: ModelOption | undefined,
  fallbackModelId?: string,
): IrisProviderId | null {
  if (model !== undefined) return model.provider;
  return fallbackModelId === undefined
    ? null
    : inferProviderFromModelId(fallbackModelId);
}

export function isModelBlocked(
  model: ModelOption | undefined,
  limits: IrisProviderLimits | undefined,
  fallbackModelId?: string,
): boolean {
  const provider = resolveSelectedProvider(model, fallbackModelId);
  return provider !== null && isProviderBlocked(provider, limits);
}

export function pickAvailableModel(
  models: readonly ModelOption[],
  limits: IrisProviderLimits | undefined,
  preferredModelId: string,
  defaultDeepModelId?: string,
): ModelOption | null {
  const preferred = models.find((m) => m.id === preferredModelId);
  if (preferred !== undefined && !isModelBlocked(preferred, limits)) {
    return preferred;
  }
  if (defaultDeepModelId !== undefined) {
    const defaultDeep = models.find((m) => m.id === defaultDeepModelId);
    if (defaultDeep !== undefined && !isModelBlocked(defaultDeep, limits)) {
      return defaultDeep;
    }
  }
  const desiredTier = preferred?.tier ?? "deep";
  const sameTier = models.find(
    (m) => m.tier === desiredTier && !isModelBlocked(m, limits),
  );
  if (sameTier !== undefined) return sameTier;
  return models.find((m) => !isModelBlocked(m, limits)) ?? null;
}

export function formatProviderGroupStatus(
  limit: ProviderLimitSnapshot | undefined,
  nowMs?: number,
): { readonly label: string; readonly tone: "warn" | "danger" } | null {
  if (limit === undefined || limit.status === "ok") return null;
  if (limit.status === "blocked") {
    if (limit.scope === "key_policy") {
      return { label: "Disabled", tone: "danger" };
    }
    const reset = formatBudgetResetTime(limit.resetsAt, nowMs);
    return {
      label: reset === null ? "Cap reached" : `Cap reached · resets ${reset}`,
      tone: "danger",
    };
  }
  if (limit.remainingUsd !== null) {
    const pct =
      limit.utilizationRatio === null
        ? null
        : Math.round(limit.utilizationRatio * 100);
    const left = formatCompactUsd(limit.remainingUsd);
    return {
      label:
        pct !== null && pct >= 85
          ? `${String(pct)}% · ${left} left`
          : `${left} left`,
      tone: "warn",
    };
  }
  return { label: "Near limit", tone: "warn" };
}

function subjectLabel(limit: ProviderLimitSnapshot): string {
  return formatBudgetSubject(limit.provider, limit.scope, limit.period);
}

function buildBlockedNotice(input: {
  readonly active: ProviderLimitSnapshot;
  readonly selectedModel: ModelOption | undefined;
  readonly selectedModelId?: string | undefined;
  readonly defaultDeepModelId?: string | undefined;
  readonly models: readonly ModelOption[];
  readonly limits: IrisProviderLimits;
  readonly nowMs?: number | undefined;
}): ComposerBudgetNotice {
  const {
    active,
    selectedModel,
    selectedModelId,
    defaultDeepModelId,
    models,
    limits,
    nowMs,
  } = input;
  const currentId = selectedModel?.id ?? selectedModelId ?? "";
  const fallbackCandidate = pickAvailableModel(
    models,
    limits,
    currentId,
    defaultDeepModelId,
  );
  const fallbackModel =
    fallbackCandidate !== null && fallbackCandidate.id !== currentId
      ? fallbackCandidate
      : null;

  if (active.scope === "key_policy") {
    return {
      kind: "blocked",
      title: active.reason ?? "Provider disabled",
      detail:
        fallbackModel === null
          ? "Check LLM Gateway key permissions to re-enable."
          : "Choose another provider to keep chatting.",
      fallbackModel,
      allBlocked: fallbackModel === null,
    };
  }

  const parts: string[] = [];
  if (active.spentUsd !== null && active.hardLimitUsd !== null) {
    parts.push(
      `${formatCompactUsd(active.spentUsd)} / ${formatCompactUsd(active.hardLimitUsd)}`,
    );
  }
  const reset = formatBudgetResetTime(active.resetsAt, nowMs);
  if (reset !== null) parts.push(`resets ${reset}`);
  return {
    kind: "blocked",
    title: `${subjectLabel(active)} cap reached`,
    detail: parts.join(" · "),
    fallbackModel,
    allBlocked: fallbackModel === null,
  };
}

function formatWarningTitle(limit: ProviderLimitSnapshot): string {
  const subject = subjectLabel(limit);
  const pct =
    limit.utilizationRatio === null
      ? null
      : Math.round(limit.utilizationRatio * 100);
  if (pct !== null && pct >= 75) {
    return `${subject} budget at ${String(pct)}%`;
  }
  return `${subject} soft limit reached`;
}

function buildWarningDetail(
  primary: ProviderLimitSnapshot,
  secondary: ProviderLimitSnapshot | null,
  nowMs?: number,
): string {
  const parts: string[] = [];
  if (primary.remainingUsd !== null && primary.hardLimitUsd !== null) {
    parts.push(
      `${formatCompactUsd(primary.remainingUsd)} left of ${formatCompactUsd(primary.hardLimitUsd)}`,
    );
  }
  const reset = formatBudgetResetTime(primary.resetsAt, nowMs);
  if (reset !== null) parts.push(`resets ${reset}`);
  if (secondary !== null && secondary.remainingUsd !== null) {
    const label =
      secondary.provider === null
        ? "Shared"
        : PROVIDER_LABELS[secondary.provider];
    parts.push(`${label} ${formatCompactUsd(secondary.remainingUsd)} left`);
  }
  return parts.join(" · ");
}

function pickPrimaryWarning(
  globalWarn: ProviderLimitSnapshot | null,
  providerWarn: ProviderLimitSnapshot | null,
): {
  readonly primary: ProviderLimitSnapshot;
  readonly secondary: ProviderLimitSnapshot | null;
} | null {
  if (globalWarn === null) {
    return providerWarn === null
      ? null
      : { primary: providerWarn, secondary: null };
  }
  if (providerWarn === null) {
    return { primary: globalWarn, secondary: null };
  }
  const globalScore =
    (globalWarn.severity === "critical" ? 10 : 0) +
    (globalWarn.utilizationRatio ?? 0);
  const provScore =
    (providerWarn.severity === "critical" ? 10 : 0) +
    (providerWarn.utilizationRatio ?? 0);
  return globalScore >= provScore
    ? { primary: globalWarn, secondary: providerWarn }
    : { primary: providerWarn, secondary: globalWarn };
}

function buildWarningNotice(
  primary: ProviderLimitSnapshot,
  secondary: ProviderLimitSnapshot | null,
  nowMs?: number,
): ComposerBudgetNotice {
  return {
    kind: "warning",
    severity: primary.severity === "critical" ? "critical" : "warn",
    key: `${primary.provider ?? "global"}:${primary.period ?? "any"}:${primary.severity}`,
    title: formatWarningTitle(primary),
    detail: buildWarningDetail(primary, secondary, nowMs),
  };
}

export function deriveComposerBudgetNotice(options: {
  readonly selectedModel: ModelOption | undefined;
  readonly selectedModelId?: string | undefined;
  readonly defaultDeepModelId?: string | undefined;
  readonly models: readonly ModelOption[];
  readonly limits: IrisProviderLimits | undefined;
  readonly nowMs?: number;
}): ComposerBudgetNotice | null {
  const { limits, nowMs } = options;
  if (limits === undefined) return null;

  const provider = resolveSelectedProvider(
    options.selectedModel,
    options.selectedModelId,
  );
  const providerLimit = provider === null ? null : limits.byProvider[provider];
  const blocked =
    providerLimit?.status === "blocked"
      ? providerLimit
      : limits.global.status === "blocked"
        ? limits.global
        : null;
  if (blocked !== null) {
    return buildBlockedNotice({
      active: blocked,
      selectedModel: options.selectedModel,
      selectedModelId: options.selectedModelId,
      defaultDeepModelId: options.defaultDeepModelId,
      models: options.models,
      limits,
      nowMs,
    });
  }

  const chosen = pickPrimaryWarning(
    limits.global.status === "warning" ? limits.global : null,
    providerLimit?.status === "warning" ? providerLimit : null,
  );
  return chosen === null
    ? null
    : buildWarningNotice(chosen.primary, chosen.secondary, nowMs);
}

function buildBlockedProvidersAlert(
  blocked: readonly IrisProviderId[],
  globalReason: string | null,
): TopBarBudgetAlert {
  const names = blocked.map((p) => PROVIDER_LABELS[p]);
  const first = names[0];
  const pillText =
    first !== undefined && names.length === 1
      ? `${first} cap`
      : `${String(names.length)} caps`;
  const notes = [`${names.join(", ")} cap reached`];
  if (globalReason !== null) notes.push(globalReason);
  return {
    tone: "danger",
    pillText,
    tooltip: `${notes.join(" · ")} · click for details`,
  };
}

function buildWarningProvidersAlert(
  warnings: readonly IrisProviderId[],
  limits: IrisProviderLimits,
): TopBarBudgetAlert {
  const notes: string[] = [];
  if (limits.global.reason !== null) notes.push(limits.global.reason);
  for (const p of warnings) {
    const reason = limits.byProvider[p].reason;
    if (reason !== null) notes.push(reason);
  }
  return {
    tone: "warn",
    pillText: null,
    tooltip: `${notes.join(" · ")} · click for details`,
  };
}

export function deriveTopBarBudgetAlert(
  limits: IrisProviderLimits | undefined,
  nowMs?: number,
): TopBarBudgetAlert | null {
  if (limits === undefined) return null;
  if (limits.global.status === "blocked") {
    const reset = formatBudgetResetTime(limits.global.resetsAt, nowMs);
    const suffix = reset === null ? "" : ` (resets ${reset})`;
    return {
      tone: "danger",
      pillText: "Cap reached",
      tooltip: `${limits.global.reason ?? "Global API cap reached"}${suffix} · click for details`,
    };
  }

  const blocked = IRIS_PROVIDERS.filter(
    (p) => limits.byProvider[p].status === "blocked",
  );
  if (blocked.length > 0) {
    return buildBlockedProvidersAlert(blocked, limits.global.reason);
  }

  if (limits.global.severity === "critical") {
    const pct = Math.round((limits.global.utilizationRatio ?? 0) * 100);
    return {
      tone: "warn",
      pillText: `${String(pct)}% cap`,
      tooltip: `${limits.global.reason ?? "Shared budget near cap"} · click for details`,
    };
  }

  const warnings = IRIS_PROVIDERS.filter(
    (p) => limits.byProvider[p].status === "warning",
  );
  if (limits.global.status === "warning" || warnings.length > 0) {
    return buildWarningProvidersAlert(warnings, limits);
  }

  return null;
}
