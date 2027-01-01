import type { ReactNode } from "react";
import {
  PlayerPageSurvivalSchema,
  type PlayerPageSurvival,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import {
  formatDistanceKm,
  formatDurationMs,
  formatInt,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { FactsPanel, ProfileRead, type Fact } from "./parts.tsx";

const TICK_MS = 50;
const ALL_TIME = "All time";

function Graves({ graves }: { readonly graves: PlayerPageSurvival["graves"] }) {
  return (
    <FactsPanel
      title="Graves"
      items={[
        ["Created", formatInt(graves.gravesCreated)],
        ["Recovered", formatInt(graves.gravesRecovered)],
        ["Expired", formatInt(graves.gravesExpired)],
      ]}
    />
  );
}

const count = (label: string, value: number): Fact => [label, formatInt(value)];
const distance = (label: string, value: number): Fact => [
  label,
  formatDistanceKm(value),
];

function Survival({ vanilla, graves }: PlayerPageSurvival) {
  if (vanilla === null)
    return (
      <>
        <EmptyState>Minecraft’s own statistics haven’t arrived yet.</EmptyState>
        <Graves graves={graves} />
      </>
    );
  return (
    <>
      <FactsPanel
        title="Mining and crafting"
        note={ALL_TIME}
        items={[
          count("Blocks mined", vanilla.blocksMined),
          count("Ores mined", vanilla.oresMined),
          count("Blocks placed", vanilla.blocksPlaced),
          count("Items crafted", vanilla.itemsCrafted),
          count("Chests opened", vanilla.chestsOpened),
          count("Animals bred", vanilla.animalsBred),
          count("Fish caught", vanilla.fishCaught),
          count("Villager trades", vanilla.villagerTrades),
          count("Raids won", vanilla.raidsWon),
        ]}
      />
      <FactsPanel
        title="Travel"
        note={ALL_TIME}
        items={[
          distance("Walked", vanilla.distanceWalkCm),
          distance("Sprinted", vanilla.distanceSprintCm),
          distance("By elytra", vanilla.distanceElytraCm),
          distance("By boat", vanilla.distanceBoatCm),
          distance("On horseback", vanilla.distanceHorseCm),
        ]}
      />
      <FactsPanel
        title="Damage and bosses"
        note={ALL_TIME}
        items={[
          count("Damage dealt", vanilla.damageDealt),
          count("Damage taken", vanilla.damageTaken),
          count("Damage blocked", vanilla.damageBlocked),
          count("Mobs slain", vanilla.mobKillsVanilla),
          [
            "Since last death",
            formatDurationMs(vanilla.timeSinceDeathTicks * TICK_MS),
          ],
          ...Object.entries(vanilla.bossesSlain).map(([boss, kills]) =>
            count(`${formatTitleIdentifier(boss)} slain`, kills),
          ),
        ]}
      />
      <Graves graves={graves} />
    </>
  );
}

export function SurvivalSection({
  uuid,
}: {
  readonly uuid: string;
}): ReactNode {
  return (
    <ProfileRead
      uuid={uuid}
      section="survival"
      schema={PlayerPageSurvivalSchema}
      label="Loading survival"
    >
      {(data) => <Survival {...data} />}
    </ProfileRead>
  );
}
