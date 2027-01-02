import type {
  CompetitionCriteria,
  CompetitionStatus,
} from "@scout-for-lol/data";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PageLoading } from "@scout-for-lol/design-system/domain/profile/page-states";
import { useId, useState } from "react";
import { StandingsTable } from "#src/components/competition/standings-table.tsx";
import { SECTION_HEADING } from "#src/components/friendly-classes.ts";
import { relativeTime } from "#src/components/match-story/match-model.ts";
import { scoreLabel, scoreShare } from "#src/lib/competitions/standings.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

/** Rows shown before "See all". */
const PREVIEW = 6;

export type Leaderboard =
  | RouterOutputs["competition"]["leaderboard"]
  | undefined;

export function CompetitionStandings(props: {
  status: CompetitionStatus;
  criteria: CompetitionCriteria;
  leaderboard: Leaderboard;
  isLoading: boolean;
  loadError: string | undefined;
  onRetry: () => void;
  myPlayerId: number | undefined;
  /** Left out when the viewer may not recompute standings. */
  refresh:
    | { busy: boolean; error: string | undefined; run: () => void }
    | undefined;
}) {
  const headingId = useId();
  const [all, setAll] = useState(false);
  const [nowMs] = useState(() => Date.now());
  const rows =
    (props.leaderboard?.entries.length ?? 0) +
    (props.leaderboard?.unrecorded?.length ?? 0);
  return (
    <Panel asChild>
      <section aria-labelledby={headingId} className="grid min-w-0 gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 id={headingId} className={SECTION_HEADING}>
            Standings
          </h2>
          {props.refresh === undefined ? null : (
            <Chip
              variant="ghost"
              disabled={props.refresh.busy}
              onClick={props.refresh.run}
            >
              {props.refresh.busy ? "Refreshing…" : "Refresh standings"}
            </Chip>
          )}
        </div>
        {props.refresh?.error === undefined ? null : (
          <p role="alert" className="m-0 text-scout-danger">
            {props.refresh.error}
          </p>
        )}
        <StandingsBody
          {...props}
          limit={all ? undefined : PREVIEW}
          rows={rows}
        />
        {!all && rows > PREVIEW ? (
          <Chip
            variant="ghost"
            className="justify-self-start"
            onClick={() => {
              setAll(true);
            }}
          >
            See all {rows}
          </Chip>
        ) : null}
        {props.leaderboard === null ||
        props.leaderboard === undefined ? null : (
          <p className="m-0 text-sm text-scout-subtle">
            Updated{" "}
            {relativeTime(
              new Date(props.leaderboard.calculatedAt).getTime(),
              nowMs,
            )}
          </p>
        )}
      </section>
    </Panel>
  );
}

function StandingsBody(
  props: Parameters<typeof CompetitionStandings>[0] & {
    limit: number | undefined;
    rows: number;
  },
) {
  if (props.status === "DRAFT") {
    return <p className="m-0 text-scout-subtle">Not started yet.</p>;
  }
  if (props.isLoading) {
    return <PageLoading shape="list" rows={4} label="Loading standings…" />;
  }
  if (props.loadError !== undefined && props.rows === 0) {
    return (
      <div role="alert" className="flex flex-wrap items-center gap-3">
        <p className="m-0 text-scout-danger">{props.loadError}</p>
        <Chip variant="ghost" onClick={props.onRetry}>
          Retry
        </Chip>
      </div>
    );
  }
  if (props.rows === 0) {
    return <p className="m-0 text-scout-subtle">No standings yet.</p>;
  }
  const entries = props.leaderboard?.entries ?? [];
  const [leader] = entries;
  return (
    <StandingsTable
      label="Standings"
      entries={entries}
      unrecorded={props.leaderboard?.unrecorded}
      running={props.status === "ACTIVE"}
      limit={props.limit}
      myPlayerId={props.myPlayerId}
      scoreFormatter={(entry) => scoreLabel(entry, props.criteria)}
      share={(entry) => scoreShare(entry, leader)}
    />
  );
}
