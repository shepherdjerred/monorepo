import type { ReactNode } from "react";
import {
  PlayerPageProgressSchema,
  type PlayerPageProgress,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import type { PlayerProgressionCard } from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import {
  formatAdvancementTab,
  formatDateTime,
  formatInt,
  formatShardOutcome,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { FactsPanel, ProfileRead, ProfileTable, type Fact } from "./parts.tsx";

function questFacts(
  data: PlayerProgressionCard,
  completed: number | null,
): Fact[] {
  return [
    ["Quest points", formatInt(data.questPoints)],
    ["Quests completed", completed === null ? "—" : formatInt(completed)],
    ["Collections", formatInt(data.questCollections)],
    ["Daily bounties", formatInt(data.dailyBountiesCompleted)],
    ["Weekly bounties", formatInt(data.weeklyBountiesCompleted)],
    ...Object.entries(data.questReputations)
      .toSorted((left, right) => right[1] - left[1])
      .map(([faction, score]): Fact => [
        `${formatTitleIdentifier(faction)} reputation`,
        formatInt(score),
      ]),
  ];
}

function unlockFacts(data: PlayerProgressionCard): Fact[] {
  return [
    ["Storm advancements", formatInt(data.advancementsStormCount)],
    [
      "Minecraft advancements, all time",
      formatInt(data.advancementsVanillaCount),
    ],
    ...Object.entries(data.advancementsByTab)
      .filter(([tab, count]) => tab !== "vanilla" && count > 0)
      .map(([tab, count]): Fact => [
        `${formatAdvancementTab(tab)} advancements`,
        formatInt(count),
      ]),
    ["Best shard tier", formatInt(data.highestStormTier)],
    ["Spells unlocked", formatInt(data.spellsUnlocked)],
    ["Spells cast", formatInt(data.spellCastsTotal)],
    ["Spell foci", formatInt(data.spellFociCount)],
  ];
}

function Progress({ progression, questsCompleted }: PlayerPageProgress) {
  if (progression === null)
    return <EmptyState>No progress recorded for this player yet.</EmptyState>;
  const spells = Object.entries(progression.spellCastBreakdown).toSorted(
    (left, right) => right[1] - left[1],
  );
  return (
    <>
      <FactsPanel
        title="Quests"
        items={questFacts(progression, questsCompleted)}
      />
      <FactsPanel
        title="Advancements and spells"
        items={unlockFacts(progression)}
      />
      <ProfileTable
        title="Latest unlocks"
        columns={{ headers: ["Advancement", "Group", "When"] }}
        empty="No advancements unlocked yet."
        rows={progression.recentAdvancements.map((item) => ({
          key: item.eventId,
          cells: [
            item.title,
            formatAdvancementTab(item.tab),
            formatDateTime(item.occurredAt),
          ],
        }))}
      />
      <ProfileTable
        title="Shard forge"
        columns={{
          headers: ["Item", "Tier", "Result", "Shards", "When"],
          numbers: ["Shards"],
        }}
        empty="No shards forged yet."
        rows={progression.recentShardUpgrades.map((item) => ({
          key: item.eventId,
          cells: [
            formatTitleIdentifier(item.itemMaterial),
            `${formatInt(item.fromTier)} to ${formatInt(item.toTier)}`,
            formatShardOutcome(item.outcome),
            formatInt(item.shardsSpent),
            formatDateTime(item.occurredAt),
          ],
        }))}
      />
      {spells.length === 0 ? null : (
        <ProfileTable
          title="Spells cast"
          columns={{ headers: ["Spell", "Casts"], numbers: ["Casts"] }}
          empty="No spells cast yet."
          rows={spells.map(([spell, casts]) => ({
            key: spell,
            cells: [formatTitleIdentifier(spell), formatInt(casts)],
          }))}
        />
      )}
    </>
  );
}

export function ProgressSection({
  uuid,
}: {
  readonly uuid: string;
}): ReactNode {
  return (
    <ProfileRead
      uuid={uuid}
      section="progress"
      schema={PlayerPageProgressSchema}
      label="Loading progress"
    >
      {(data) => <Progress {...data} />}
    </ProfileRead>
  );
}
