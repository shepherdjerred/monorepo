#!/usr/bin/env bun

import path from "node:path";
import { fileURLToPath } from "node:url";
import { requireEnv } from "@shepherdjerred/root-scripts/lib/run.ts";
import {
  anthropicDesiredState,
  anthropicFederationDesiredState,
} from "#scripts/anthropic-desired-state.ts";
import type { FetchLike } from "./anthropic-federation-auth.ts";
import {
  listSpendLimits,
  listWorkspaces,
  type LiveSpendLimit,
  type SpendLimitsProbeResult,
} from "./anthropic-spend-limit-api.ts";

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
