import { PlayerIdSchema } from "@scout-for-lol/data";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { StandingsTable } from "#src/components/competition/standings-table.tsx";

const ENTRIES = [
  {
    playerId: PlayerIdSchema.parse(1),
    playerName: "RiverQuartz",
    rank: 1,
    score: 104,
  },
  {
    playerId: PlayerIdSchema.parse(2),
    playerName: "TidalWren",
    rank: 2,
    score: 19,
    metadata: { resetNote: "Riot reset this player's rank on April 29." },
  },
];
const UNRECORDED = [
  { playerId: PlayerIdSchema.parse(3), playerName: "Marrow" },
];

function rows(running: boolean, limit?: number) {
  const markup = renderToStaticMarkup(
    <StandingsTable
      label="Standings"
      entries={ENTRIES}
      unrecorded={UNRECORDED}
      running={running}
      limit={limit}
    />,
  );
  return markup.split("<li").slice(1);
}

describe("standings", () => {
  test("list a player without a rank last, with no place", () => {
    const [, second, last] = rows(true);
    expect(second).toContain("rank on April 29.");
    expect(last).toContain("No rank yet");
    expect(last).toContain('scout-standings-row__place"></span>');
  });

  test("say no rank was recorded once the competition has ended", () => {
    expect(rows(false).at(-1)).toContain("No rank recorded");
  });

  test("count players without a rank toward the preview", () => {
    expect(rows(true, 2)).toHaveLength(2);
  });
});
