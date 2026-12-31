import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scout-for-lol/design-system/components/table";
import {
  TimelinePagination,
  type TimelineCursor,
} from "#src/components/match/timeline-pagination.tsx";
import {
  sentenceCase,
  timelinePlayerName,
  type TimelinePlayer,
} from "#src/components/match/timeline-event-fields.ts";
import { matchClock } from "#src/lib/player/match-review.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";

type TimelineFrame = RouterOutputs["consumerMatch"]["frames"]["rows"][number];

/** What a row says about its player; who the player is has its own column. */
export const FRAME_COLUMNS: readonly (keyof TimelineFrame)[] = [
  "frame_index",
  "frame_timestamp_ms",
  "position_x",
  "position_y",
  "current_gold",
  "total_gold",
  "gold_per_second",
  "minions_killed",
  "jungle_minions_killed",
  "level",
  "xp",
  "time_enemy_spent_controlled",
  "ability_haste",
  "ability_power",
  "armor",
  "attack_damage",
  "attack_speed",
  "health",
  "health_max",
  "magic_resist",
  "movement_speed",
  "power",
  "power_max",
  "total_damage_done",
  "total_damage_done_to_champions",
  "total_damage_taken",
];

const FRAME_LABELS: Partial<Record<keyof TimelineFrame, string>> = {
  frame_index: "Frame",
  frame_timestamp_ms: "Time",
  xp: "XP",
};

function displayCell(
  column: keyof TimelineFrame,
  value: TimelineFrame[keyof TimelineFrame],
): string {
  if (value === null) return "—";
  if (typeof value === "string") return value;
  return column === "frame_timestamp_ms"
    ? matchClock(value)
    : value.toLocaleString();
}

export function TimelineFrameTable(props: {
  rows: TimelineFrame[];
  players: readonly TimelinePlayer[];
  error: boolean;
  pending: boolean;
  page: number;
  nextCursor: TimelineCursor | null | undefined;
  onPrevious: () => void;
  onNext: (cursor: TimelineCursor) => void;
}) {
  if (props.error) {
    return <p className="text-sm text-scout-danger">Frames did not load.</p>;
  }
  return (
    <>
      <div className="overflow-x-auto rounded-3xl border border-scout-border bg-scout-surface">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Player</TableHead>
              {FRAME_COLUMNS.map((column) => (
                <TableHead key={column}>
                  {FRAME_LABELS[column] ?? sentenceCase(column)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {props.rows.map((frame) => (
              <TableRow
                key={`${frame.frame_index.toString()}:${frame.participant_id.toString()}`}
              >
                <TableCell className="font-medium whitespace-nowrap">
                  {timelinePlayerName(props.players, frame.participant_id)}
                </TableCell>
                {FRAME_COLUMNS.map((column) => (
                  <TableCell key={column}>
                    {displayCell(column, frame[column])}
                  </TableCell>
                ))}
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
      <TimelinePagination
        page={props.page}
        pending={props.pending}
        nextCursor={props.nextCursor}
        onPrevious={props.onPrevious}
        onNext={props.onNext}
      />
    </>
  );
}
