import {
  CorpusScopeDecisionSchema,
  type GuildInventory,
} from "#shared/discord-archive/discord-archive-schemas.ts";
import {
  discordArchiveInventoryEntries,
  discordArchiveInventoryScopeChanges,
} from "#observability/metrics-discord-archive.ts";

const SCOPE_CHANGE_LABELS = [
  "added",
  "scope-decision-changed",
  "removed",
] as const;

function resetInventoryMetrics(guild: string): void {
  for (const decision of CorpusScopeDecisionSchema.options) {
    discordArchiveInventoryEntries.remove({ guild, decision });
  }
  for (const change of SCOPE_CHANGE_LABELS) {
    discordArchiveInventoryScopeChanges.remove({ guild, change });
  }
}

function countScopeChanges(input: {
  guild: string;
  inventory: GuildInventory;
  baselineInventory: GuildInventory;
}): void {
  const { guild, inventory, baselineInventory } = input;
  const previousById = new Map(
    baselineInventory.entries.map((entry) => [
      entry.channelId,
      entry.scopeDecision,
    ]),
  );
  const currentIds = new Set<string>();
  for (const entry of inventory.entries) {
    currentIds.add(entry.channelId);
    const previous = previousById.get(entry.channelId);
    if (previous === undefined) {
      discordArchiveInventoryScopeChanges.inc({ guild, change: "added" });
    } else if (previous !== entry.scopeDecision) {
      discordArchiveInventoryScopeChanges.inc({
        guild,
        change: "scope-decision-changed",
      });
    }
  }
  for (const entry of baselineInventory.entries) {
    if (!currentIds.has(entry.channelId)) {
      discordArchiveInventoryScopeChanges.inc({ guild, change: "removed" });
    }
  }
}

/** Replaces one guild's inventory gauges and scope-change counters. */
export function recordInventoryMetrics(input: {
  guild: string;
  inventory: GuildInventory;
  baselineInventory: GuildInventory | undefined;
}): void {
  const { guild, inventory, baselineInventory } = input;
  resetInventoryMetrics(guild);
  for (const entry of inventory.entries) {
    discordArchiveInventoryEntries.inc({
      guild,
      decision: entry.scopeDecision,
    });
  }
  if (baselineInventory !== undefined) {
    countScopeChanges({ guild, inventory, baselineInventory });
  }
}
