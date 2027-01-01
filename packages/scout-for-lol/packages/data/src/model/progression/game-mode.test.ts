import { expect, test } from "vitest";
import { QueueTypeSchema } from "#src/model/core/state.ts";
import { GAME_MODES } from "#src/model/progression/game-mode.ts";

test("puts each map's queues together and leaves only lobbies out", () => {
  const modeOf = new Map(
    GAME_MODES.flatMap(({ label, queues }) =>
      queues.map((queue) => [queue, label] as const),
    ),
  );
  expect(
    Map.groupBy(
      QueueTypeSchema.options,
      (queue) => modeOf.get(queue) ?? "none",
    ),
  ).toEqual(
    new Map([
      [
        "Summoner's Rift",
        [
          "solo",
          "flex",
          "ranked 5s",
          "clash",
          "quickplay",
          "swiftplay",
          "normal",
          "draft pick",
        ],
      ],
      ["ARAM", ["aram clash", "aram"]],
      ["URF and ARURF", ["arurf", "urf"]],
      ["Arena", ["arena"]],
      ["Classic Summoner's Rift", ["classic"]],
      ["Classic ARAM Mayhem", ["classic aram mayhem"]],
      ["Brawl", ["brawl"]],
      ["ARAM Mayhem", ["aram mayhem"]],
      ["Doom Bots — Easy", ["easy doom bots"]],
      ["Doom Bots — Normal", ["normal doom bots"]],
      ["Doom Bots — Hard", ["hard doom bots"]],
      ["none", ["custom", "tournament"]],
      ["Co-op vs AI", ["co-op vs ai"]],
    ]),
  );
});
