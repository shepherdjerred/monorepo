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
