import { expect, test } from "vitest";
import { playersReads } from "@shepherdjerred/storm-stats/server/next/players.ts";
import { PlayerPageSessionsSchema } from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import { testDatabase } from "./test-visits.ts";

const NOW = new Date("2026-12-20T20:00:00.000Z");
const { store, play, visit } = testDatabase(NOW);

function sessions(id: string, query: string) {
  const read = playersReads.find(({ path }) =>
    path.endsWith("/:id/sessions"),
  )?.read;
  if (read === undefined) throw new Error("No sessions read");
  return store().read((db) =>
    read({
      db,
      now: NOW,
      params: { id },
      query: new URLSearchParams(query),
      viewer: "public",
    }),
  );
}

test("session history ignores a world or mode in an old link", () => {
  const hero = play("Hero", "2026-12-18T20:00:00.000Z");
  visit(hero.uuid, "Hero", "2026-12-19T20:00:00.000Z", 2);
  const answer = sessions("Hero", "world=skylands&mode=creative&sort=oldest");
  if (answer.status !== 200) throw new Error(answer.error);
  const { total } = PlayerPageSessionsSchema.parse(answer.body);
  expect(total).toBe(2);
  expect(JSON.stringify(answer.body)).not.toMatch(/world|mode/iu);
  expect(sessions("Hero", "from=nope").status).toBe(400);
  expect(sessions("Nobody", "").status).toBe(404);
});
