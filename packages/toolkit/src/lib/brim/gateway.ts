import os from "node:os";
import path from "node:path";
import { z } from "zod";
import type { Environment } from "@shepherdjerred/config/sources/env.ts";
import { resolveCredentialValues } from "#lib/credentials.ts";
import {
  COCOA_EPOCH_OFFSET_SECONDS,
  UsageSnapshotSchema,
  type UsageSnapshot,
  type UsageWindow,
} from "./cache.ts";
import { BrimServiceUnavailableError, loadStaleQuotaCache } from "./errors.ts";
import { writePrivateFile } from "./sync/manifest.ts";

const GATEWAY_REQUEST_TIMEOUT_MS = 4000;
const FIVE_HOUR_DURATION_SECONDS = 5 * 3600;

export const GatewayQuotaWindowSchema = z.object({
  window_id: z.string().min(1),
  window_label: z.string().min(1),
  window_kind: z.string().min(1),
  used_percent: z.number().nullable().optional(),
  resets_at: z.string().nullable().optional(),
});

export type GatewayQuotaWindow = z.infer<typeof GatewayQuotaWindowSchema>;

export const GatewayQuotaSnapshotSchema = z.object({
  provider: z.string().min(1),
  account_key: z.string().nullable().optional(),
  source_cli: z.string().nullable().optional(),
  host: z.string().nullable().optional(),
  plan_tier: z.string().nullable().optional(),
  credits_balance: z.union([z.string(), z.number()]).nullable().optional(),
  windows: z.array(GatewayQuotaWindowSchema),
  captured_at: z.string().min(1),
});

export type GatewayQuotaSnapshot = z.infer<typeof GatewayQuotaSnapshotSchema>;

export const GatewayProviderPrioritySchema = z.object({
  provider: z.string().min(1),
  priority: z.number(),
  updated_at: z.string().nullable().optional(),
});

export type GatewayProviderPriority = z.infer<
  typeof GatewayProviderPrioritySchema
>;

export const GatewayQuotasResponseSchema = z.union([
  z.array(GatewayQuotaSnapshotSchema),
  z.object({ snapshots: z.array(GatewayQuotaSnapshotSchema) }),
  z.object({ quotas: z.array(GatewayQuotaSnapshotSchema) }),
]);

export const GatewayPrioritiesResponseSchema = z.union([
  z.array(GatewayProviderPrioritySchema),
  z.object({ priorities: z.array(GatewayProviderPrioritySchema) }),
]);

const GatewayWindowKindObjectSchema = z.record(z.string(), z.unknown());

const GATEWAY_PROVIDER_MAP: ReadonlyMap<string, string> = new Map([
  ["claude", "claude-code"],
  ["claude-code", "claude-code"],
  ["anthropic", "claude-code"],
  ["codex", "codex"],
  ["openai", "codex"],
  ["agy", "antigravity"],
  ["antigravity", "antigravity"],
  ["google", "antigravity"],
  ["gemini", "antigravity"],
  ["cursor", "cursor"],
  ["cursor-agent", "cursor"],
  ["grok", "grok"],
  ["xai", "grok"],
  ["muse", "muse"],
  ["meta", "muse"],
  ["kimi", "kimi"],
  ["kimi-code", "kimi"],
  ["moonshot", "kimi"],
]);

function nonEmpty(value: string | null | undefined): string | undefined {
  if (value === undefined || value === null) return undefined;
  const trimmed = value.trim();
  return trimmed.length === 0 ? undefined : trimmed;
}

export type GatewayUrlOptions = {
  readonly environment?: Environment;
};

/**
 * Resolves the `llm-gateway` base URL from `LLM_GATEWAY_URL`, returning
 * `undefined` when unset or blank.
 */
export function resolveLlmGatewayUrl(
  options: GatewayUrlOptions = {},
): string | undefined {
  const env = options.environment ?? Bun.env;
  return nonEmpty(env["LLM_GATEWAY_URL"]);
}

export type GatewayTokenOptions = {
  readonly environment?: Environment;
  readonly resolveCredentials?: typeof resolveCredentialValues;
};

/**
 * Resolves the `llm-gateway` admin Bearer token from `LLM_GATEWAY_ADMIN_TOKEN`
 * in the environment, falling back to `resolveCredentialValues`.
 */
export async function resolveLlmGatewayToken(
  options: GatewayTokenOptions = {},
): Promise<string | undefined> {
  const env = options.environment ?? Bun.env;
  const ambient = nonEmpty(env["LLM_GATEWAY_ADMIN_TOKEN"]);
  if (ambient !== undefined) return ambient;
  const resolveCredentials =
    options.resolveCredentials ?? resolveCredentialValues;
  try {
    const resolved = await resolveCredentials(["LLM_GATEWAY_ADMIN_TOKEN"]);
    return nonEmpty(resolved["LLM_GATEWAY_ADMIN_TOKEN"]);
  } catch {
    return undefined;
  }
}

function parseIsoTimestampMs(iso: string): number {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) {
    throw new TypeError(`Invalid llm-gateway ISO timestamp "${iso}"`);
  }
  return ms;
}

/**
 * Converts an ISO-8601 timestamp string to Apple/Cocoa reference-date seconds
 * (`Date.parse(iso) / 1000 - COCOA_EPOCH_OFFSET_SECONDS`) matching
 * `UsageSnapshotSchema`.
 */
export function isoToCocoaSeconds(iso: string): number {
  return parseIsoTimestampMs(iso) / 1000 - COCOA_EPOCH_OFFSET_SECONDS;
}

/**
 * Maps `llm-gateway` `source_cli` / `provider` identifiers to Brim's canonical
 * provider IDs.
 */
export function mapGatewayProvider(
  sourceCli: string | null | undefined,
  provider: string,
): string {
  const cli = nonEmpty(sourceCli)?.toLowerCase();
  if (cli !== undefined) {
    const mappedCli = GATEWAY_PROVIDER_MAP.get(cli);
    if (mappedCli !== undefined) return mappedCli;
  }
  const normalizedProvider = provider.trim().toLowerCase();
  return GATEWAY_PROVIDER_MAP.get(normalizedProvider) ?? normalizedProvider;
}

function inferModelNameFromLabel(label: string): string {
  const stripped = label
    .trim()
    .replace(/\s+(?:5-hour|weekly|monthly)$/iu, "")
    .trim();
  return stripped.length > 0 ? stripped : label.trim();
}

const SIMPLE_WINDOW_KINDS: ReadonlyMap<
  string,
  Record<string, unknown>
> = new Map([
  ["weekly", { weekly: {} }],
  ["monthly", { monthly: {} }],
  ["rolling_5h", { rolling: { durationSeconds: FIVE_HOUR_DURATION_SECONDS } }],
  ["five_hour", { rolling: { durationSeconds: FIVE_HOUR_DURATION_SECONDS } }],
  ["5-hour", { rolling: { durationSeconds: FIVE_HOUR_DURATION_SECONDS } }],
  ["5h", { rolling: { durationSeconds: FIVE_HOUR_DURATION_SECONDS } }],
  ["credits", { credits: {} }],
  ["provider_defined", { providerDefined: {} }],
  ["providerdefined", { providerDefined: {} }],
  ["entitlement", { entitlement: {} }],
]);

function parseJsonWindowKind(trimmed: string): Record<string, unknown> | null {
  if (!trimmed.startsWith("{")) return null;
  try {
    const parsed: unknown = JSON.parse(trimmed);
    const record = GatewayWindowKindObjectSchema.safeParse(parsed);
    return record.success ? record.data : null;
  } catch {
    return null;
  }
}

function parseModelScopedWindowKind(
  trimmed: string,
  lower: string,
  windowLabel: string,
): Record<string, unknown> | null {
  if (lower === "model_scoped" || lower === "modelscoped") {
    return { modelScoped: { model: inferModelNameFromLabel(windowLabel) } };
  }
  if (!lower.startsWith("model_scoped:") && !lower.startsWith("modelscoped:")) {
    return null;
  }
  const model = trimmed.slice(trimmed.indexOf(":") + 1).trim();
  return {
    modelScoped: {
      model: model.length > 0 ? model : inferModelNameFromLabel(windowLabel),
    },
  };
}

function mapGatewayWindowKind(
  rawKind: string,
  windowLabel: string,
): Record<string, unknown> {
  const trimmed = rawKind.trim();
  const jsonKind = parseJsonWindowKind(trimmed);
  if (jsonKind !== null) return jsonKind;

  const lower = trimmed.toLowerCase();
  const simple = SIMPLE_WINDOW_KINDS.get(lower);
  if (simple !== undefined) return simple;

  if (lower === "rolling") {
    return windowLabel.toLowerCase().includes("5-hour")
      ? { rolling: { durationSeconds: FIVE_HOUR_DURATION_SECONDS } }
      : { rolling: {} };
  }

  return (
    parseModelScopedWindowKind(trimmed, lower, windowLabel) ?? { [trimmed]: {} }
  );
}

function mapGatewayWindow(
  window: GatewayQuotaWindow,
  sourceTimestamp: number,
): UsageWindow {
  const resetsAt = nonEmpty(window.resets_at);
  return {
    id: window.window_id,
    label: window.window_label,
    kind: mapGatewayWindowKind(window.window_kind, window.window_label),
    usedPercent: window.used_percent ?? null,
    resetAt: resetsAt === undefined ? null : isoToCocoaSeconds(resetsAt),
    sourceTimestamp,
  };
}

function buildPriorityLookup(
  priorities: readonly GatewayProviderPriority[],
): Map<string, number> {
  const lookup = new Map<string, number>();
  for (const entry of priorities) {
    const provider = mapGatewayProvider(undefined, entry.provider);
    const existing = lookup.get(provider);
    if (existing === undefined || entry.priority < existing) {
      lookup.set(provider, entry.priority);
    }
  }
  return lookup;
}

function formatCreditsBalance(
  creditsBalance: string | number | null | undefined,
): string | undefined {
  if (creditsBalance === null || creditsBalance === undefined) {
    return undefined;
  }
  if (typeof creditsBalance === "number") {
    return Number.isFinite(creditsBalance) ? String(creditsBalance) : undefined;
  }
  const trimmed = creditsBalance.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function buildSnapshotNotes(
  quota: GatewayQuotaSnapshot,
  priority: number | undefined,
): string[] {
  const notes: string[] = [];
  if (priority !== undefined) {
    notes.push(`priority:${String(priority)}`);
  }
  const host = nonEmpty(quota.host);
  if (host !== undefined) {
    notes.push(`host:${host}`);
  }
  const credits = formatCreditsBalance(quota.credits_balance);
  if (credits !== undefined) {
    notes.push(`credits:${credits}`);
  }
  return notes;
}

/**
 * Converts `llm-gateway` quota snapshots and optional provider priorities into
 * Brim `UsageSnapshot` values sorted by priority ascending, then newest
 * capture timestamp first, and validated with `UsageSnapshotSchema`.
 */
export function mapGatewayQuotasToSnapshots(
  quotas: readonly GatewayQuotaSnapshot[],
  priorities: readonly GatewayProviderPriority[] = [],
): UsageSnapshot[] {
  const priorityByProvider = buildPriorityLookup(priorities);
  const mapped = quotas.map((quota, index) => {
    const provider = mapGatewayProvider(quota.source_cli, quota.provider);
    const capturedMs = parseIsoTimestampMs(quota.captured_at);
    const sourceTimestamp = capturedMs / 1000 - COCOA_EPOCH_OFFSET_SECONDS;
    const priority = priorityByProvider.get(provider);
    const accountLabel = nonEmpty(quota.account_key) ?? null;
    const planTier = nonEmpty(quota.plan_tier);
    const notes = buildSnapshotNotes(quota, priority);
    const snapshot = UsageSnapshotSchema.parse({
      provider,
      accountLabel,
      plan:
        planTier === undefined
          ? null
          : { name: planTier, monthlyCostUSD: null },
      priority: priority ?? null,
      windows: quota.windows.map((window) =>
        mapGatewayWindow(window, sourceTimestamp),
      ),
      ...(notes.length > 0 ? { notes } : {}),
      sourceTimestamp,
      freshness: { current: {} },
    });
    return {
      snapshot,
      priority: priority ?? Number.POSITIVE_INFINITY,
      capturedMs,
      index,
    };
  });

  mapped.sort((left, right) => {
    if (left.priority !== right.priority) return left.priority - right.priority;
    if (left.capturedMs !== right.capturedMs) {
      return right.capturedMs - left.capturedMs;
    }
    return left.index - right.index;
  });

  return mapped.map((item) => item.snapshot);
}

function extractQuotas(
  payload: z.infer<typeof GatewayQuotasResponseSchema>,
): GatewayQuotaSnapshot[] {
  if (Array.isArray(payload)) return payload;
  return "snapshots" in payload ? payload.snapshots : payload.quotas;
}

function extractPriorities(
  payload: z.infer<typeof GatewayPrioritiesResponseSchema>,
): GatewayProviderPriority[] {
  return Array.isArray(payload) ? payload : payload.priorities;
}

async function gatewayGet(
  baseUrl: string,
  route: string,
  token: string,
  fetchFn: typeof fetch,
): Promise<Response> {
  let response: Response;
  try {
    response = await fetchFn(new URL(route, baseUrl), {
      method: "GET",
      headers: { authorization: `Bearer ${token}` },
      redirect: "error",
      signal: AbortSignal.timeout(GATEWAY_REQUEST_TIMEOUT_MS),
    });
  } catch (error: unknown) {
    throw new BrimServiceUnavailableError(
      "llm-gateway service could not be reached",
      { cause: error },
    );
  }
  if (response.status >= 500) {
    throw new BrimServiceUnavailableError(
      `llm-gateway service returned ${String(response.status)}`,
    );
  }
  return response;
}

async function fetchGatewayPriorities(
  baseUrl: string,
  token: string,
  fetchFn: typeof fetch,
): Promise<GatewayProviderPriority[]> {
  let response: Response;
  try {
    response = await gatewayGet(
      baseUrl,
      "/admin/v1/priorities",
      token,
      fetchFn,
    );
  } catch (error: unknown) {
    if (error instanceof BrimServiceUnavailableError) return [];
    throw error;
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(
      `llm-gateway priority request failed (${String(response.status)})`,
    );
  }
  if (!response.ok) return [];
  const parsed = GatewayPrioritiesResponseSchema.parse(await response.json());
  return extractPriorities(parsed);
}

export type LoadGatewaySnapshotsOptions = {
  readonly url?: string;
  readonly token?: string;
  readonly environment?: Environment;
  readonly resolveCredentials?: typeof resolveCredentialValues;
  readonly cachePath?: string;
  readonly includePriorities?: boolean;
  readonly fetch?: typeof fetch;
};

/**
 * Fetches live quotas (and optionally provider priorities) from `llm-gateway`
 * `/admin/v1/quotas` and `/admin/v1/priorities`, caches successful snapshots
 * privately, and degrades to stale cached snapshots on `BrimServiceUnavailableError`.
 */
export async function loadGatewayRankingSnapshots(
  options: LoadGatewaySnapshotsOptions = {},
): Promise<UsageSnapshot[]> {
  const url = nonEmpty(options.url) ?? resolveLlmGatewayUrl(options);
  if (url === undefined) {
    throw new Error("LLM_GATEWAY_URL is not configured");
  }

  const token =
    nonEmpty(options.token) ?? (await resolveLlmGatewayToken(options));
  if (token === undefined) {
    throw new Error(
      "Missing llm-gateway admin credential (LLM_GATEWAY_ADMIN_TOKEN)",
    );
  }

  const cache =
    options.cachePath ??
    path.join(os.homedir(), ".toolkit", "llm-gateway", "quotas.json");
  const fetchFn = options.fetch ?? fetch;
  const includePriorities = options.includePriorities ?? true;

  let snapshots: UsageSnapshot[];
  try {
    const [quotasResponse, priorities] = await Promise.all([
      gatewayGet(url, "/admin/v1/quotas", token, fetchFn),
      includePriorities
        ? fetchGatewayPriorities(url, token, fetchFn)
        : Promise.resolve([]),
    ]);
    if (!quotasResponse.ok) {
      throw new Error(
        `llm-gateway quota request failed (${String(quotasResponse.status)})`,
      );
    }
    const parsedQuotas = GatewayQuotasResponseSchema.parse(
      await quotasResponse.json(),
    );
    snapshots = mapGatewayQuotasToSnapshots(
      extractQuotas(parsedQuotas),
      priorities,
    );
    await writePrivateFile(cache, JSON.stringify(snapshots));
  } catch (error: unknown) {
    if (!(error instanceof BrimServiceUnavailableError)) throw error;
    snapshots = await loadStaleQuotaCache(cache, error);
  }

  return snapshots;
}
