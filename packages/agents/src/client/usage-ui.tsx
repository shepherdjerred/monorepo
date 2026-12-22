import type { AgentUsageSummary } from "#shared/contract.ts";
import { Chip, type DescriptionItem } from "@shepherdjerred/console-ui";
import {
  formatExactTokens,
  formatUsageCost,
  formatUsageSummaryCompact,
} from "#client/usage-format.ts";

export function AgentUsageChip({
  usage,
}: {
  readonly usage: AgentUsageSummary;
}): React.JSX.Element {
  return <Chip label="LLM" value={formatUsageSummaryCompact(usage)} />;
}

export function buildAgentUsageItems(
  usage: AgentUsageSummary,
  options: {
    readonly formatTime: (iso: string) => string;
  },
): readonly DescriptionItem[] {
  const cachedTokens =
    usage.cachedInputTokens > 0
      ? usage.cachedInputTokens
      : usage.cacheReadTokens;
  const cachedDetail =
    usage.cacheWriteTokens > 0
      ? `${formatExactTokens(cachedTokens)} (read ${formatExactTokens(usage.cacheReadTokens)} · write ${formatExactTokens(usage.cacheWriteTokens)})`
      : formatExactTokens(cachedTokens);

  return [
    {
      label: "Model",
      value: usage.models.length > 0 ? usage.models.join(", ") : "—",
      mono: true,
    },
    { label: "Turns", value: formatExactTokens(usage.turns) },
    { label: "Total tokens", value: formatExactTokens(usage.totalTokens) },
    { label: "Input tokens", value: formatExactTokens(usage.inputTokens) },
    { label: "Cached tokens", value: cachedDetail },
    { label: "Output tokens", value: formatExactTokens(usage.outputTokens) },
    {
      label: "Reasoning tokens",
      value: formatExactTokens(usage.reasoningTokens),
    },
    {
      label: "Cost",
      value:
        usage.billingMode === null
          ? formatUsageCost(usage.costUsd)
          : `${formatUsageCost(usage.costUsd)} (${usage.billingMode})`,
    },
    ...(usage.providers.length > 0
      ? [{ label: "Providers", value: usage.providers.join(", ") }]
      : []),
    ...(usage.lastSeenAt === null
      ? []
      : [{ label: "Last turn", value: options.formatTime(usage.lastSeenAt) }]),
  ];
}
