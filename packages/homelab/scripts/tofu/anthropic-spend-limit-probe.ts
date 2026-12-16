#!/usr/bin/env bun

import path from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { requireEnv } from "@shepherdjerred/root-scripts/lib/run.ts";
import {
  anthropicDesiredState,
  anthropicFederationDesiredState,
} from "#scripts/anthropic-desired-state.ts";
import type { FetchLike } from "./anthropic-federation-auth.ts";

const WORKSPACES_ENDPOINT =
  "https://api.anthropic.com/v1/organizations/workspaces";
const SPEND_LIMITS_ENDPOINT =
  "https://api.anthropic.com/v1/organizations/spend_limits";
const ANTHROPIC_API_VERSION = "2023-06-01";
const SPEND_LIMITS_BETA_HEADER = "spend-limit-reads-2026-09-26";
const REQUEST_TIMEOUT_MS = 15_000;
const MAX_PAGES = 20;

export type SpendLimitStatus =
  | "api-managed"
  | "manually-verified"
  | "unverified";

export type SpendLimitStack = "anthropic" | "anthropic-federation";

export type ConfiguredAnthropicCap = {
  readonly stack: SpendLimitStack;
  readonly key: string;
  readonly scope: "organization" | "workspace";
  readonly workspaceName: string | null;
  readonly workspaceId: string | null;
  readonly period: "monthly";
  readonly desiredAmountCents: string;
  readonly tofuManaged: boolean;
};

export type SpendLimitCapReport = ConfiguredAnthropicCap & {
  readonly observedAmountCents: string | null;
  readonly status: SpendLimitStatus;
  readonly reason: string;
};

export type SpendLimitProbeReport = {
  readonly checkedAt: string;
  readonly apiCapability: "available" | "unavailable";
  readonly apiHttpStatus: number;
  readonly caps: readonly SpendLimitCapReport[];
  readonly summary: {
    readonly total: number;
    readonly apiManaged: number;
    readonly manuallyVerified: number;
    readonly unverified: number;
  };
};

export type ManualCapVerification = {
  readonly stack: SpendLimitStack;
  readonly key: string;
  readonly verifiedAmountCents: string;
};

const WorkspacesPageSchema = z
  .object({
    data: z.array(
      z.object({ id: z.string().min(1), name: z.string().min(1) }).loose(),
    ),
    has_more: z.boolean().optional(),
    last_id: z.string().nullable().optional(),
  })
  .loose();

const SpendLimitItemSchema = z
  .object({
    amount: z.union([z.string(), z.number()]).transform(String),
    period: z.string(),
    scope: z
      .object({
        type: z.string(),
        workspace_id: z.string().nullable().optional(),
      })
      .loose(),
  })
  .loose();

const SpendLimitsPageSchema = z
  .object({
    data: z.array(SpendLimitItemSchema),
    has_more: z.boolean().optional(),
    next_page: z.string().nullable().optional(),
    last_id: z.string().nullable().optional(),
  })
  .loose();

type LiveSpendLimit = z.infer<typeof SpendLimitItemSchema>;
type SpendLimitsProbeResult =
  | { readonly available: false; readonly status: number }
  | {
      readonly available: true;
      readonly status: number;
      readonly limits: readonly LiveSpendLimit[];
    };

/** Extract every configured Anthropic spend cap from desired-state documents. */
export function extractConfiguredAnthropicCaps(input: {
  readonly anthropic?: unknown;
  readonly anthropicFederation?: unknown;
}): ConfiguredAnthropicCap[] {
  const caps: ConfiguredAnthropicCap[] = [];

  if (input.anthropic !== undefined) {
    const parsed = anthropicDesiredState.parse(input.anthropic);
    const tofuManaged = parsed.anthropic_manage_spend_limits === true;
    for (const [key, limit] of Object.entries(
      parsed.anthropic_organization_spend_limits,
    )) {
      caps.push({
        stack: "anthropic",
        key,
        scope: "organization",
        workspaceName: null,
        workspaceId: null,
        period: limit.period,
        desiredAmountCents: limit.amount,
        tofuManaged,
      });
    }
    for (const [key, limit] of Object.entries(
      parsed.anthropic_workspace_spend_limits,
    )) {
      const workspace = parsed.anthropic_workspaces[limit.workspace_key];
      caps.push({
        stack: "anthropic",
        key,
        scope: "workspace",
        workspaceName: workspace?.name ?? limit.workspace_key,
        workspaceId: workspace?.workspace_id ?? null,
        period: limit.period,
        desiredAmountCents: limit.amount,
        tofuManaged,
      });
    }
  }

  if (input.anthropicFederation !== undefined) {
    const parsed = anthropicFederationDesiredState.parse(
      input.anthropicFederation,
    );
    for (const [key, workspace] of Object.entries(
      parsed.anthropic_federation_workspaces,
    )) {
      caps.push({
        stack: "anthropic-federation",
        key,
        scope: "workspace",
        workspaceName: workspace.name,
        workspaceId: null,
        period: "monthly",
        desiredAmountCents: workspace.monthly_spend_limit_cents,
        tofuManaged: parsed.anthropic_federation_manage_workspace_spend_limits,
      });
    }
  }

  return caps;
}

async function fetchJson(
  url: string,
  headers: Record<string, string>,
  fetcher: FetchLike,
  label: string,
): Promise<{ readonly status: number; readonly body: unknown }> {
  let response: Response;
  try {
    response = await fetcher(url, {
      method: "GET",
      redirect: "error",
      headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch {
    throw new Error(
      `Anthropic ${label} request failed; provider output withheld`,
    );
  }

  if (response.status === 403 || response.status === 404) {
    return { status: response.status, body: null };
  }
  if (!response.ok) {
    throw new Error(
      `Anthropic ${label} request failed (HTTP ${String(response.status)}); provider output withheld`,
    );
  }

  try {
    return { status: response.status, body: await response.json() };
  } catch {
    throw new Error(
      `Anthropic ${label} returned invalid JSON; provider output withheld`,
    );
  }
}

async function listWorkspaces(
  adminApiKey: string,
  fetcher: FetchLike,
): Promise<Map<string, string>> {
  const byName = new Map<string, string>();
  let afterId: string | undefined;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url =
      afterId === undefined
        ? `${WORKSPACES_ENDPOINT}?limit=100`
        : `${WORKSPACES_ENDPOINT}?limit=100&after_id=${encodeURIComponent(afterId)}`;
    const result = await fetchJson(
      url,
      { "x-api-key": adminApiKey, "anthropic-version": ANTHROPIC_API_VERSION },
      fetcher,
      "workspaces",
    );
    if (result.status !== 200) {
      throw new Error(
        `Anthropic workspaces request failed (HTTP ${String(result.status)}); provider output withheld`,
      );
    }
    const parsed = WorkspacesPageSchema.safeParse(result.body);
    if (!parsed.success) {
      throw new Error(
        "Anthropic workspaces returned an unexpected body; provider output withheld",
      );
    }
    for (const workspace of parsed.data.data) {
      byName.set(workspace.name, workspace.id);
    }
    const nextId = parsed.data.last_id;
    if (
      nextId === undefined ||
      nextId === null ||
      nextId === "" ||
      parsed.data.has_more !== true
    ) {
      break;
    }
    afterId = nextId;
  }
  return byName;
}

async function listSpendLimits(
  adminApiKey: string,
  fetcher: FetchLike,
): Promise<SpendLimitsProbeResult> {
  const limits: LiveSpendLimit[] = [];
  let cursor: string | undefined;
  let lastStatus = 200;

  for (let page = 0; page < MAX_PAGES; page += 1) {
    const url =
      cursor === undefined
        ? `${SPEND_LIMITS_ENDPOINT}?limit=100`
        : `${SPEND_LIMITS_ENDPOINT}?limit=100&page=${encodeURIComponent(cursor)}`;
    const result = await fetchJson(
      url,
      {
        "x-api-key": adminApiKey,
        "anthropic-version": ANTHROPIC_API_VERSION,
        "anthropic-beta": SPEND_LIMITS_BETA_HEADER,
      },
      fetcher,
      "spend-limits",
    );
    lastStatus = result.status;
    if (result.status === 403 || result.status === 404) {
      return { available: false, status: result.status };
    }
    const parsed = SpendLimitsPageSchema.safeParse(result.body);
    if (!parsed.success) {
      throw new Error(
        "Anthropic spend-limits returned an unexpected body; provider output withheld",
      );
    }
    limits.push(...parsed.data.data);
    const nextCursor = parsed.data.next_page ?? parsed.data.last_id;
    if (
      nextCursor === undefined ||
      nextCursor === null ||
      nextCursor === "" ||
      parsed.data.has_more !== true
    ) {
      break;
    }
    cursor = nextCursor;
  }
  return { available: true, status: lastStatus, limits };
}

function findMatchingLimit(
  cap: ConfiguredAnthropicCap,
  resolvedWorkspaceId: string | null,
  limits: readonly LiveSpendLimit[],
): LiveSpendLimit | undefined {
  return limits.find((limit) => {
    if (limit.period !== cap.period) return false;
    if (cap.scope === "organization") {
      return limit.scope.type === "organization";
    }
    return (
      resolvedWorkspaceId !== null &&
      limit.scope.type === "workspace" &&
      limit.scope.workspace_id === resolvedWorkspaceId
    );
  });
}

function makeCapReport(
  cap: ConfiguredAnthropicCap,
  outcome: {
    readonly workspaceId: string | null;
    readonly observedAmountCents: string | null;
    readonly status: SpendLimitStatus;
    readonly reason: string;
  },
): SpendLimitCapReport {
  return { ...cap, ...outcome };
}

function evaluateCap(
  cap: ConfiguredAnthropicCap,
  workspaceId: string | null,
  spendLimits: SpendLimitsProbeResult,
  manual: ReadonlyMap<string, string>,
): SpendLimitCapReport {
  const manualMatches =
    manual.get(`${cap.stack}:${cap.key}`) === cap.desiredAmountCents;

  if (!spendLimits.available) {
    return makeCapReport(cap, {
      workspaceId,
      observedAmountCents: null,
      status: manualMatches ? "manually-verified" : "unverified",
      reason: manualMatches
        ? "spend-limit-api-unavailable-manual-verification-recorded"
        : "spend-limit-api-unavailable",
    });
  }
  if (workspaceId === null && cap.scope === "workspace") {
    return makeCapReport(cap, {
      workspaceId: null,
      observedAmountCents: null,
      status: "unverified",
      reason: "workspace-not-found",
    });
  }

  const observed = findMatchingLimit(cap, workspaceId, spendLimits.limits);
  if (observed === undefined) {
    return makeCapReport(cap, {
      workspaceId,
      observedAmountCents: null,
      status: manualMatches ? "manually-verified" : "unverified",
      reason: manualMatches
        ? "api-limit-absent-manual-verification-recorded"
        : "limit-not-found",
    });
  }
  if (observed.amount !== cap.desiredAmountCents) {
    return makeCapReport(cap, {
      workspaceId,
      observedAmountCents: observed.amount,
      status: "unverified",
      reason: "amount-mismatch",
    });
  }
  return makeCapReport(cap, {
    workspaceId,
    observedAmountCents: observed.amount,
    status: cap.tofuManaged ? "api-managed" : "manually-verified",
    reason: cap.tofuManaged
      ? "api-matches-tofu-managed-cap"
      : "api-matches-console-cap-tofu-flag-disabled",
  });
}

/**
 * Read-only probe against Anthropic's Admin API reporting whether each
 * configured spend cap is `api-managed`, `manually-verified`, or `unverified`.
 * Never mutates provider state and never assumes a GA date.
 */
export async function probeAnthropicSpendLimits(options: {
  readonly adminApiKey: string;
  readonly caps: readonly ConfiguredAnthropicCap[];
  readonly manualVerifications?: readonly ManualCapVerification[];
  readonly fetch?: FetchLike;
  readonly now?: () => Date;
}): Promise<SpendLimitProbeReport> {
  if (options.adminApiKey.trim() === "") {
    throw new Error(
      "Anthropic spend-limit probe requires ANTHROPIC_ADMIN_API_KEY",
    );
  }
  const fetcher = options.fetch ?? fetch;
  const now = options.now ?? (() => new Date());
  const manual = new Map(
    (options.manualVerifications ?? []).map((entry) => [
      `${entry.stack}:${entry.key}`,
      entry.verifiedAmountCents,
    ]),
  );

  const needsWorkspaceLookup = options.caps.some(
    (cap) => cap.scope === "workspace" && cap.workspaceId === null,
  );
  const workspacesByName = needsWorkspaceLookup
    ? await listWorkspaces(options.adminApiKey, fetcher)
    : new Map<string, string>();
  const spendLimits = await listSpendLimits(options.adminApiKey, fetcher);

  const reports = options.caps.map((cap) => {
    const resolvedWorkspaceId =
      cap.scope === "organization"
        ? null
        : (cap.workspaceId ??
          (cap.workspaceName === null
            ? null
            : (workspacesByName.get(cap.workspaceName) ?? null)));
    return evaluateCap(cap, resolvedWorkspaceId, spendLimits, manual);
  });

  return {
    checkedAt: now().toISOString(),
    apiCapability: spendLimits.available ? "available" : "unavailable",
    apiHttpStatus: spendLimits.status,
    caps: reports,
    summary: {
      total: reports.length,
      apiManaged: reports.filter((entry) => entry.status === "api-managed")
        .length,
      manuallyVerified: reports.filter(
        (entry) => entry.status === "manually-verified",
      ).length,
      unverified: reports.filter((entry) => entry.status === "unverified")
        .length,
    },
  };
}

export function parseManualVerificationArgs(
  args: readonly string[],
): ManualCapVerification[] {
  const entries: ManualCapVerification[] = [];
  for (let index = 0; index < args.length; index += 1) {
    if (args[index] !== "--manual-verified") continue;
    const raw = args[index + 1];
    if (raw === undefined) {
      throw new Error(
        "--manual-verified requires <stack>:<key>=<amount_cents>",
      );
    }
    const match = /^(anthropic|anthropic-federation):([^=]+)=(\d+)$/u.exec(raw);
    if (
      match?.[1] === undefined ||
      match[2] === undefined ||
      match[3] === undefined
    ) {
      throw new Error(
        `Invalid --manual-verified value "${raw}"; expected <anthropic|anthropic-federation>:<key>=<cents>`,
      );
    }
    entries.push({
      stack: match[1] === "anthropic" ? "anthropic" : "anthropic-federation",
      key: match[2],
      verifiedAmountCents: match[3],
    });
  }
  return entries;
}

async function main(): Promise<void> {
  const manualVerifications = parseManualVerificationArgs(Bun.argv.slice(2));
  const homelabRoot = fileURLToPath(new URL("../..", import.meta.url));
  const anthropicRaw: unknown = await Bun.file(
    path.join(homelabRoot, "src/tofu/anthropic/desired-state.json"),
  ).json();
  const federationRaw: unknown = await Bun.file(
    path.join(homelabRoot, "src/tofu/anthropic-federation/desired-state.json"),
  ).json();
  const caps = extractConfiguredAnthropicCaps({
    anthropic: anthropicRaw,
    anthropicFederation: federationRaw,
  });
  const report = await probeAnthropicSpendLimits({
    adminApiKey: requireEnv("ANTHROPIC_ADMIN_API_KEY"),
    caps,
    manualVerifications,
  });
  console.log(JSON.stringify(report, null, 2));
}

if (import.meta.main) {
  await main();
}
