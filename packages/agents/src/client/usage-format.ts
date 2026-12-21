import {
  AgentMetadataSchema,
  type AgentLinkSummary,
  type AgentRecord,
  type AgentUsageSummary,
} from "#shared/contract.ts";

const CURRENCY_FORMAT = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

const MICRO_CURRENCY_FORMAT = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  minimumFractionDigits: 4,
  maximumFractionDigits: 4,
});

const COMPACT_NUMBER_FORMAT = new Intl.NumberFormat("en-US", {
  notation: "compact",
  maximumFractionDigits: 1,
});

const INT_FORMAT = new Intl.NumberFormat("en-US", {
  maximumFractionDigits: 0,
});

export function formatPriorityLabel(
  priority: string | null | undefined,
): string | null {
  if (priority === null || priority === undefined) return null;
  const trimmed = priority.trim();
  if (trimmed.length === 0) return null;
  return trimmed.toLowerCase() === "later" ? "Later" : trimmed.toUpperCase();
}

export type AgentHerdrMeta = {
  readonly customName: string | null;
  readonly task: string | null;
  readonly pinned: boolean;
  readonly statusOverride: string | null;
};

export function readAgentHerdrMeta(agent: AgentRecord): AgentHerdrMeta {
  const parsed = AgentMetadataSchema.safeParse(agent.metadata);
  if (!parsed.success) {
    return {
      customName: null,
      task: null,
      pinned: false,
      statusOverride: null,
    };
  }
  return {
    customName: parsed.data.herdrAgentName ?? null,
    task: parsed.data.herdrTask ?? null,
    pinned: parsed.data.herdrPinned === true,
    statusOverride: parsed.data.herdrStatusOverride ?? null,
  };
}

export function agentDisplayName(agent: AgentRecord): string {
  return readAgentHerdrMeta(agent).customName ?? agent.name;
}

export function formatCompactTokens(tokens: number): string {
  const safe = Number.isFinite(tokens) ? Math.max(0, Math.round(tokens)) : 0;
  return COMPACT_NUMBER_FORMAT.format(safe);
}

export function formatExactTokens(tokens: number): string {
  const safe = Number.isFinite(tokens) ? Math.max(0, Math.round(tokens)) : 0;
  return INT_FORMAT.format(safe);
}

export function formatUsageCost(costUsd: number): string {
  const safe = Number.isFinite(costUsd) ? Math.max(0, costUsd) : 0;
  if (safe > 0 && safe < 0.01) {
    return MICRO_CURRENCY_FORMAT.format(safe);
  }
  return CURRENCY_FORMAT.format(safe);
}

export function formatUsageSummaryCompact(usage: AgentUsageSummary): string {
  const parts: string[] = [];
  const latestModel = usage.models[0];
  if (latestModel !== undefined && latestModel.length > 0) {
    parts.push(latestModel);
  }
  parts.push(`${String(usage.turns)} ${usage.turns === 1 ? "turn" : "turns"}`);
  parts.push(`${formatCompactTokens(usage.totalTokens)} tok`);
  parts.push(formatUsageCost(usage.costUsd));
  return parts.join(" · ");
}

export function formatCurrency(value: number): string {
  return CURRENCY_FORMAT.format(value);
}

const PROVIDER_DISPLAY_NAMES = new Map<string, string>([
  ["claude-code", "Claude Code"],
  ["codex", "Codex"],
  ["antigravity", "Antigravity"],
  ["cursor", "Cursor"],
  ["grok", "Grok"],
  ["kimi", "Kimi"],
  ["muse", "Muse"],
  ["openai", "OpenAI"],
  ["anthropic", "Anthropic"],
]);

export function formatProviderName(provider: string): string {
  return PROVIDER_DISPLAY_NAMES.get(provider) ?? provider;
}

export function formatTopLinkLabel(link: AgentLinkSummary): string {
  if (link.kind === "pr") {
    const hashIndex = link.refId.lastIndexOf("#");
    if (hashIndex !== -1) {
      return link.refId.slice(hashIndex);
    }
  }
  return link.refId;
}
