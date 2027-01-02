import { RankSchema, rankToString } from "@scout-for-lol/data";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { StandingsRow } from "@scout-for-lol/design-system/domain/rows/standings-row";
import type { Standing } from "#src/lib/competitions/standings.ts";

/** Someone in a rank competition who has no rank, so no place. */
export type UnrecordedPlayer = { playerId: number; playerName: string };

export function formatScore(score: unknown): string {
  const rankResult = RankSchema.safeParse(score);
  if (rankResult.success) {
    return rankToString(rankResult.data);
  }
  if (typeof score === "number") {
    return Number.isInteger(score) ? score.toString() : score.toFixed(2);
  }
  return String(score);
}

/** Why a player's climb stopped before everyone else's, if it did. */
function resetNote(entry: Standing): string | undefined {
  const note = entry.metadata?.["resetNote"];
  return typeof note === "string" ? note : undefined;
}

/** Placed players in order, then those without a rank. */
export function StandingsTable(props: {
  label: string;
  entries: readonly Standing[];
  unrecorded?: readonly UnrecordedPlayer[] | undefined;
  /** Whether a player without a rank can still get one. */
  running?: boolean;
  /** How many rows to show; all of them when left out. */
  limit?: number | undefined;
  myPlayerId?: number | undefined;
  scoreFormatter?: (entry: Standing) => string;
  /** 0 to 1 against the leader, for the bar. */
  share?: (entry: Standing) => number | undefined;
}) {
  const limit = props.limit ?? Number.POSITIVE_INFINITY;
  const placed = props.entries.slice(0, limit);
  const waiting = (props.unrecorded ?? []).slice(0, limit - placed.length);
  const format = (entry: Standing) =>
    props.scoreFormatter?.(entry) ?? formatScore(entry.score);
  // Every value takes the room of the longest, so the bars line up.
  const widest = placed
    .map((entry) => format(entry))
    .reduce((long, next) => (next.length > long.length ? next : long), "");
  return (
    <RowList ordered aria-label={props.label}>
      {placed.map((entry) => {
        const share = props.share?.(entry);
        const note = resetNote(entry);
        return (
          <StandingsRow
            key={entry.playerId}
            place={entry.rank}
            name={entry.playerName}
            value={
              <span className="grid justify-items-end tabular-nums">
                <span className="col-start-1 row-start-1">{format(entry)}</span>
                <span
                  className="invisible col-start-1 row-start-1 h-0"
                  aria-hidden="true"
                >
                  {widest}
                </span>
              </span>
            }
            you={entry.playerId === props.myPlayerId}
            {...(note === undefined ? {} : { detail: note })}
            {...(share === undefined ? {} : { share })}
          />
        );
      })}
      {waiting.map(({ playerId, playerName }) => (
        <StandingsRow
          key={playerId}
          place={null}
          name={playerName}
          value={
            <span className="font-sans text-sm font-normal text-scout-subtle">
              {props.running === true ? "No rank yet" : "No rank recorded"}
            </span>
          }
          you={playerId === props.myPlayerId}
        />
      ))}
    </RowList>
  );
}
