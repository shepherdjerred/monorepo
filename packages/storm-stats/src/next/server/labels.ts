import type { ActivityGroup } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  ExploreMetric,
  Horizon,
  Milestone,
} from "@shepherdjerred/storm-stats/shared/explore.ts";

/** Hours played is active time; time connected says so. */
export const METRIC_LABELS: Readonly<Record<ExploreMetric, string>> = {
  players: "Players",
  newPlayers: "New players",
  returningPlayers: "Returning players",
  activeHours: "Hours played",
  connectedHours: "Hours connected",
  sessions: "Sessions",
};

export const GROUP_LABELS: Readonly<Record<ActivityGroup, string>> = {
  regular: "Regular",
  active: "Active",
  irregular: "Irregular",
  inactive: "Not lately",
};

export const HORIZON_LABELS: Readonly<Record<Horizon, string>> = {
  d1: "Day 1",
  d7: "Day 7",
  d30: "Day 30",
  w1: "Week 1",
  w2: "Week 2",
  w4: "Week 4",
};

export const MILESTONE_LABELS: Readonly<Record<Milestone, string>> = {
  ten: "Played 10 minutes on the first visit",
  spawn: "Left Spawn",
  town: "In a town",
  quest: "Finished a quest",
};

/** Every feature and action in the ingest contract, in plain words. */
const FEATURE_LABELS: ReadonlyMap<string, string> = new Map([
  ["onboarding/guide_opened", "Guides opened"],
  ["survival/home_set", "Homes set"],
  ["survival/home_used", "Trips home"],
  ["survival/warp_used", "Warps"],
  ["survival/random_teleport", "Random teleports"],
  ["economy/balance_viewed", "Balance checks"],
  ["economy/money_transferred", "Payments to players"],
  ["shops/opened", "Shops opened"],
  ["shops/bought", "Shop purchases"],
  ["shops/sold", "Shop sales"],
  ["towns/viewed", "Town pages viewed"],
  ["towns/created", "Towns founded"],
  ["towns/joined", "Towns joined"],
  ["towns/land_claimed", "Land claimed"],
  ["quests/journal_opened", "Quest journal opened"],
  ["quests/started", "Quests started"],
  ["quests/completed", "Quests finished"],
  ["spells/cast", "Spells cast"],
  ["arena/joined", "Colosseum joins"],
  ["arena/match_started", "Colosseum runs started"],
  ["arena/match_completed", "Colosseum runs finished"],
  ["arena/left", "Colosseum runs left"],
  ["search_and_destroy/joined", "Search and Destroy joins"],
  ["search_and_destroy/match_started", "Search and Destroy matches started"],
  ["search_and_destroy/match_completed", "Search and Destroy matches finished"],
  ["search_and_destroy/left", "Search and Destroy matches left"],
  ["seasonal/overview_opened", "Seasons overview opened"],
  ["seasonal/doors_opened", "Advent doors opened"],
  ["seasonal/top_opened", "Season standings opened"],
  ["voice/connected", "Voice chat connections"],
  ["voice/spoke", "Voice chat talking"],
  ["voice/group_created", "Voice groups made"],
  ["voice/group_joined", "Voice groups joined"],
]);

export function featureLabel(feature: string, action: string): string {
  const label = FEATURE_LABELS.get(`${feature}/${action}`);
  if (label === undefined)
    throw new Error(`No label for the feature ${feature}/${action}`);
  return label;
}
