/** The scoring rules and queues a competition can use, per game version. */
import {
  QueueTypeSchema,
  queueMatchesGameVariant,
  type CompetitionCriteria,
  type CompetitionGameVariant,
  type CompetitionQueueType,
  type RankAggregation,
} from "@scout-for-lol/data";

export type CriteriaState = {
  criteriaType: CompetitionCriteria["type"];
  queues: CompetitionQueueType[];
  aggregation: RankAggregation;
  championId: string;
  minGames: string;
};

export const COMPETITION_CRITERIA_OPTIONS: readonly {
  value: CompetitionCriteria["type"];
  label: string;
}[] = [
  { value: "MOST_GAMES_PLAYED", label: "Most games played" },
  { value: "MOST_WINS_PLAYER", label: "Most wins" },
  { value: "MOST_WINS_CHAMPION", label: "Most wins on a champion" },
  { value: "HIGHEST_WIN_RATE", label: "Highest win rate" },
  { value: "HIGHEST_RANK", label: "Highest rank" },
  { value: "MOST_RANK_CLIMB", label: "Most rank climb (LP)" },
];

export const RANKED_COMPETITION_QUEUES = ["solo", "flex", "ranked 5s"] as const;

export function isRankCriterion(type: CompetitionCriteria["type"]): boolean {
  return type === "HIGHEST_RANK" || type === "MOST_RANK_CLIMB";
}

export function criteriaForGameVariant(
  value: CriteriaState,
  gameVariant: CompetitionGameVariant,
): CriteriaState {
  const compatibleQueues = value.queues.filter(
    (queue) => queue === "ALL" || queueMatchesGameVariant(queue, gameVariant),
  );
  const queues: CompetitionQueueType[] =
    compatibleQueues.length === 0 ? ["ALL"] : compatibleQueues;
  return gameVariant === "CLASSIC" && isRankCriterion(value.criteriaType)
    ? { ...value, criteriaType: "MOST_GAMES_PLAYED", queues }
    : { ...value, queues };
}

export function queueOptionsForVariant(
  gameVariant: CompetitionGameVariant,
): CompetitionQueueType[] {
  return [
    "ALL",
    ...QueueTypeSchema.options.filter((queue) =>
      queueMatchesGameVariant(queue, gameVariant),
    ),
  ];
}
