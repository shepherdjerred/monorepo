import { TableCell } from "@scout-for-lol/design-system/components/table";

export type StandingsEntry = {
  playerId: number;
  playerName: string;
  rank: number;
  score: unknown;
  metadata?: Record<string, unknown>;
};

/** A player's name, and why their climb stopped before everyone else's. */
export function StandingsPlayer(props: { entry: StandingsEntry }) {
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
