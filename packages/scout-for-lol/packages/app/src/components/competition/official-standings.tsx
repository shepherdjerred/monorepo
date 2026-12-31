import {
  type CompetitionCriteria,
  type CompetitionStatus,
  QueueTypeSchema,
  queueTypeToDisplayString,
} from "@scout-for-lol/data";
import {
  formatScore,
  type StandingsEntry,
  StandingsTable,
  type UnrecordedPlayer,
} from "#src/components/competition/standings-table.tsx";
import { ChartImage } from "#src/components/scoutql/chart-image.tsx";
import { formatDate } from "#src/lib/format/format.ts";

function formatOfficialScore(
  score: unknown,
  criteria: CompetitionCriteria,
  metadata: Record<string, unknown> | undefined,
): string {
  const winningQueue = metadata?.["winningQueue"];
  const parsedQueue = QueueTypeSchema.safeParse(winningQueue);
  const queueSuffix = parsedQueue.success
    ? ` · ${queueTypeToDisplayString(parsedQueue.data)}`
    : "";

  if (criteria.type === "HIGHEST_RANK") {
    return typeof score === "number" && criteria.aggregation === "SUM"
      ? `${score.toString()} combined ladder points`
      : `${formatScore(score)}${queueSuffix}`;
  }
  if (typeof score === "number" && criteria.type === "MOST_RANK_CLIMB") {
    return criteria.aggregation === "SUM"
      ? `${score.toString()} combined LP`
      : `${score.toString()} LP${queueSuffix}`;
  }
  return formatScore(score);
}

/** The stored standings of a competition, with its chart. */
export function OfficialStandings(props: {
  visible: boolean;
  status: CompetitionStatus;
  leaderboard:
    | {
        calculatedAt: Date | string;
        entries: StandingsEntry[];
        unrecorded?: UnrecordedPlayer[] | undefined;
      }
    | null
    | undefined;
  chartSrc: string;
  criteria: CompetitionCriteria;
}) {
  const { visible, leaderboard } = props;
  if (!visible || leaderboard === null || leaderboard === undefined)
    return null;
  const { entries, unrecorded = [] } = leaderboard;
  if (entries.length + unrecorded.length === 0) {
    return (
      <p className="text-sm text-scout-subtle">
        No participants have scores yet.
      </p>
    );
  }
  return (
    <>
      <p className="text-xs text-scout-subtle">
        Updated {formatDate(leaderboard.calculatedAt)}
      </p>
      <StandingsTable
        entries={entries}
        unrecorded={unrecorded}
        running={props.status === "ACTIVE"}
        scoreFormatter={(entry) =>
          formatOfficialScore(entry.score, props.criteria, entry.metadata)
        }
      />
      {entries.length > 0 && (
        <ChartImage src={props.chartSrc} alt="Leaderboard chart" />
      )}
    </>
  );
}
