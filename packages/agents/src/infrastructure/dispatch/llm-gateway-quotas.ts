import { z } from "zod";
import {
  DISPATCH_PROVIDERS,
  ProviderQuotaSnapshotSchema,
  type DispatchProvider,
  type ProviderQuotaSnapshot,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import type { QuotaSource } from "#domain/dispatch/ports.ts";
import type { FetchLike } from "#infrastructure/llm-gateway-usage.ts";

const DEFAULT_QUOTA_TIMEOUT_MS = 2500;

const UPSTREAM_PROVIDER_MAP: Readonly<Record<string, DispatchProvider>> = {
  anthropic: "claude-code",
  openai: "codex",
  google: "antigravity",
  xai: "grok",
  meta: "muse",
};

/**
 * Dispatched Antigravity runs use Gemini models. The `antigravity-3p-*` windows
 * meter a separate pool, so using that up does not make Antigravity unavailable.
 */
const ANTIGRAVITY_WINDOW_PREFIX = "antigravity-gemini-";

// Muse names its five-hour window by its length in minutes: `300m`.
const FIVE_HOUR_PATTERN =
  /(?:^|[_\s-])(?:5\s*-?h(?:our)?|300\s*-?m(?:in(?:ute)?s?)?\b)/iu;
const WEEKLY_PATTERN = /7\s*-?d(?:ay)?|week(?:ly)?/iu;

const UpstreamQuotaWindowSchema = z.object({
  window_id: z.string(),
  window_label: z.string().optional(),
  window_kind: z.string().optional(),
  used_percent: z.number(),
  resets_at: z.string().nullable().optional(),
});

const UpstreamQuotaSnapshotSchema = z.object({
  provider: z.string(),
  windows: z.array(UpstreamQuotaWindowSchema).default([]),
  captured_at: z.string().optional(),
});

const UpstreamQuotasResponseSchema = z.array(UpstreamQuotaSnapshotSchema);

type UpstreamQuotaWindow = z.infer<typeof UpstreamQuotaWindowSchema>;
type UpstreamQuotaSnapshot = z.infer<typeof UpstreamQuotaSnapshotSchema>;

export type LlmGatewayQuotaSourceOptions = {
  readonly adminUrl?: string | undefined;
  readonly adminToken?: string | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetch?: FetchLike | undefined;
};

function clampPct(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function nonEmpty(value: string | undefined): string | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function createDefaultQuotaSnapshot(
  provider: DispatchProvider,
): ProviderQuotaSnapshot {
  return {
    provider,
    remainingPct: 100,
    fiveHourUsedPct: null,
    weeklyUsedPct: null,
    resetsAt: null,
    exhausted: false,
  };
}

export function createDefaultQuotaSnapshots(): ProviderQuotaSnapshot[] {
  return DISPATCH_PROVIDERS.map((provider) =>
    createDefaultQuotaSnapshot(provider),
  );
}

function isFiveHourWindow(window: UpstreamQuotaWindow): boolean {
  return (
    FIVE_HOUR_PATTERN.test(window.window_id) ||
    FIVE_HOUR_PATTERN.test(window.window_label ?? "")
  );
}

function isWeeklyWindow(window: UpstreamQuotaWindow): boolean {
  return (
    WEEKLY_PATTERN.test(window.window_id) ||
    WEEKLY_PATTERN.test(window.window_label ?? "")
  );
}

function pickBindingReset(
  windows: readonly UpstreamQuotaWindow[],
): string | null {
  let bestReset: string | null = null;
  let highestUsed = -1;

  for (const window of windows) {
    const resetsAt = window.resets_at ?? null;
    if (resetsAt === null) continue;
    const used = clampPct(window.used_percent);
    if (used > highestUsed) {
      highestUsed = used;
      bestReset = resetsAt;
    }
  }
  return bestReset;
}

function windowsForProvider(
  provider: DispatchProvider,
  snapshot: UpstreamQuotaSnapshot,
): readonly UpstreamQuotaWindow[] {
  return provider === "antigravity"
    ? snapshot.windows.filter((window) =>
        window.window_id.startsWith(ANTIGRAVITY_WINDOW_PREFIX),
      )
    : snapshot.windows;
}

function mapUpstreamSnapshot(
  provider: DispatchProvider,
  snapshot: UpstreamQuotaSnapshot,
): ProviderQuotaSnapshot | null {
  const windows = windowsForProvider(provider, snapshot);
  // No window for this provider's pool is unknown, not exhausted.
  if (windows.length === 0) return null;

  let fiveHourUsedPct: number | null = null;
  let weeklyUsedPct: number | null = null;
  let maxAnyUsed = 0;

  for (const window of windows) {
    const used = clampPct(window.used_percent);
    if (used > maxAnyUsed) maxAnyUsed = used;
    if (isFiveHourWindow(window)) {
      fiveHourUsedPct =
        fiveHourUsedPct === null ? used : Math.max(fiveHourUsedPct, used);
    } else if (isWeeklyWindow(window)) {
      weeklyUsedPct =
        weeklyUsedPct === null ? used : Math.max(weeklyUsedPct, used);
    }
  }

  const effectiveUsed = clampPct(
    Math.max(fiveHourUsedPct ?? 0, weeklyUsedPct ?? 0, maxAnyUsed),
  );
  const remainingPct = clampPct(100 - effectiveUsed);
  const exhausted =
    remainingPct <= 0 ||
    (fiveHourUsedPct !== null && fiveHourUsedPct >= 90) ||
    (weeklyUsedPct !== null && weeklyUsedPct >= 100);

  return ProviderQuotaSnapshotSchema.parse({
    provider,
    remainingPct,
    fiveHourUsedPct,
    weeklyUsedPct,
    resetsAt: pickBindingReset(windows),
    exhausted,
  });
}

/** The latest reading of each provider that has one. */
export function mapUpstreamQuotaSnapshots(
  rows: readonly UpstreamQuotaSnapshot[],
): ProviderQuotaSnapshot[] {
  const latestByProvider = new Map<DispatchProvider, UpstreamQuotaSnapshot>();
  for (const row of rows) {
    const mapped = UPSTREAM_PROVIDER_MAP[row.provider.trim().toLowerCase()];
    if (mapped === undefined) continue;
    const existing = latestByProvider.get(mapped);
    if (existing === undefined) {
      latestByProvider.set(mapped, row);
      continue;
    }
    const existingTime = existing.captured_at ?? "";
    const nextTime = row.captured_at ?? "";
    if (nextTime >= existingTime) {
      latestByProvider.set(mapped, row);
    }
  }
  return DISPATCH_PROVIDERS.flatMap((provider) => {
    const row = latestByProvider.get(provider);
    const snapshot =
      row === undefined ? null : mapUpstreamSnapshot(provider, row);
    return snapshot === null ? [] : [snapshot];
  });
}

/** A provider the gateway has not measured is unknown, not unavailable. */
function withDefaults(
  measured: readonly ProviderQuotaSnapshot[],
): ProviderQuotaSnapshot[] {
  return createDefaultQuotaSnapshots().map(
    (fallback) =>
      measured.find((quota) => quota.provider === fallback.provider) ??
      fallback,
  );
}

export function createLlmGatewayQuotaSource(
  options: LlmGatewayQuotaSourceOptions = {},
): QuotaSource {
  const adminUrl = nonEmpty(options.adminUrl);
  if (adminUrl === null) {
    return {
      listQuotas: () => Promise.resolve(createDefaultQuotaSnapshots()),
      measureQuotas: () => Promise.resolve(null),
    };
  }

  const endpoint = `${adminUrl.replace(/\/+$/u, "")}/admin/v1/quotas`;
  const adminToken = nonEmpty(options.adminToken);
  const timeoutMs = options.timeoutMs ?? DEFAULT_QUOTA_TIMEOUT_MS;
  const doFetch: FetchLike =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));

  const measureQuotas = async (): Promise<
    readonly ProviderQuotaSnapshot[] | null
  > => {
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (adminToken !== null) {
        headers["authorization"] = `Bearer ${adminToken}`;
      }
      const response = await doFetch(endpoint, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return null;
      }
      const raw: unknown = await response.json();
      const parsed = UpstreamQuotasResponseSchema.safeParse(raw);
      return parsed.success ? mapUpstreamQuotaSnapshots(parsed.data) : null;
    } catch {
      return null;
    }
  };

  return {
    measureQuotas,
    async listQuotas(): Promise<readonly ProviderQuotaSnapshot[]> {
      return withDefaults((await measureQuotas()) ?? []);
    },
  };
}
