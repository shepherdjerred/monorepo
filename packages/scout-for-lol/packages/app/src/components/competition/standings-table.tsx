import { RankSchema, rankToString } from "@scout-for-lol/data";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@scout-for-lol/design-system/components/table";

export type StandingsEntry = {
  playerId: number;
  playerName: string;
  rank: number;
  score: unknown;
  metadata?: Record<string, unknown>;
};

/** Someone in a rank competition who has no rank, so no place. */
export type UnrecordedPlayer = { playerId: number; playerName: string };

/** A player's name, and why their climb stopped before everyone else's. */
function StandingsPlayer(props: { entry: StandingsEntry }) {
  const { playerName, metadata } = props.entry;
  const resetNote = metadata?.["resetNote"];
  return (
    <TableCell className="font-medium">
      {playerName}
      {typeof resetNote === "string" && (
        <p className="text-xs font-normal text-scout-subtle">{resetNote}</p>
      )}
    </TableCell>
  );
}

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

export function StandingsTable(props: {
  entries: StandingsEntry[];
  unrecorded?: UnrecordedPlayer[];
  /** Whether a player without a rank can still get one. */
  running?: boolean;
  scoreFormatter?: (entry: StandingsEntry) => string;
}) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-12">#</TableHead>
          <TableHead>Player</TableHead>
          <TableHead>Score</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {props.entries.map((entry) => (
          <TableRow key={entry.playerId}>
            <TableCell>{entry.rank}</TableCell>
            <StandingsPlayer entry={entry} />
            <TableCell>
              {props.scoreFormatter?.(entry) ?? formatScore(entry.score)}
            </TableCell>
          </TableRow>
        ))}
        {props.unrecorded?.map(({ playerId, playerName }) => (
          <TableRow key={playerId}>
            <TableCell />
            <TableCell className="font-medium">{playerName}</TableCell>
            <TableCell className="text-scout-subtle">
              {props.running === true ? "No rank yet" : "No rank recorded"}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
