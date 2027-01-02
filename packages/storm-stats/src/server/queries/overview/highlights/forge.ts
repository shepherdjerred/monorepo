import {
  formatCalendarDayLabel,
  formatCount,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import {
  formatTier,
  isPluralItem,
} from "@shepherdjerred/storm-stats/shared/format/format-names.ts";
import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import { daysAgo } from "@shepherdjerred/storm-stats/server/queries/overview/days.ts";
import {
  TOP_TIER,
  loadForges,
} from "@shepherdjerred/storm-stats/server/queries/overview/events-log.ts";
import { playerLookup } from "@shepherdjerred/storm-stats/server/queries/overview/people.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";
import type { HighlightSource } from "./candidate.ts";

const DAYS = 30;
const LOWEST_TIER_TOLD = 3;

/** The highest Storm Shard tier forged lately, newest first. */
export const forgeHighlight: HighlightSource = (db, now) => {
  const forges = loadForges(db);
  const since = daysAgo(now, DAYS);
  const playerOf = playerLookup(db);
  const recent = forges
    .filter((forge) => forge.at >= since && forge.tier >= LOWEST_TIER_TOLD)
    .toSorted((a, b) => b.tier - a.tier || b.at.localeCompare(a.at));
  for (const forge of recent) {
    const player = playerOf(forge.uuid);
    if (player === null) continue;
    const times = forges.filter((other) => other.tier >= forge.tier).length;
    const day = toPacificDay(forge.at);
    const item = inWords(forge.material.toLowerCase()).toLowerCase();
    const tier = formatTier(forge.tier).replace("tier", "Tier");
    // Nothing is better than the top tier.
    const told = forge.tier < TOP_TIER ? `${tier} or better` : tier;
    return {
      kind: "forge",
      day,
      highlight: {
        id: `forge ${forge.id}`,
        title: `${player.name} forged ${isPluralItem(item) ? "" : "a "}${formatTier(forge.tier)} ${item}`,
        text: `On ${formatCalendarDayLabel(day)}. ${told} has been forged ${formatCount(times, "time")}.`,
        href: "/adventure#shards",
        action: "Storm Shards",
        player,
        // Netherite comes from the Nether, and Colosseum slides have Hearthland.
        backdrop: { kind: "world", world: "world_nether", fromAbove: false },
        item: forge.material.toLowerCase(),
      },
    };
  }
  return null;
};
