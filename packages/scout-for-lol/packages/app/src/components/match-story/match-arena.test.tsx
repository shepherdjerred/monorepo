import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import { arenaDetailFixture } from "#src/components/match-story/match-arena.fixture.ts";
import {
  friendsOf,
  viewerOf,
} from "#src/components/match-story/match-model.ts";
import {
  MATCH_FIXTURE_NOW,
  matchDetailFixture,
} from "#src/components/match-story/match-page.fixture.ts";
import { MatchPage } from "#src/components/match-story/match-page.tsx";
import { ordinal, sidesOf } from "#src/components/match-story/match-sides.ts";

function render(detail: ReturnType<typeof arenaDetailFixture>): string {
  return renderToStaticMarkup(
    <MemoryRouter>
      <MatchPage
        detail={detail}
        story={{ status: "loading" }}
        profilePath="/players/1"
        now={MATCH_FIXTURE_NOW}
        tips={null}
      />
    </MemoryRouter>,
  );
}

describe("an Arena match", () => {
  const detail = arenaDetailFixture();
  const { match } = detail;

  test("the fixture reproduces the bug: team ids merge competing duos", () => {
    expect(match.teams).toHaveLength(4);
    expect(match.teams.every((team) => team.participants.length === 4)).toBe(
      true,
    );
  });

  test("lists every duo with its placement, in placement order", () => {
    const sides = sidesOf(match, viewerOf(match));
    expect(sides.map((side) => side.title)).toEqual([
      "1st place",
      "2nd place",
      "3rd place",
      "4th place",
      "5th place",
      "6th place",
      "7th place",
      "8th place",
    ]);
    expect(sides.every((side) => side.participants.length === 2)).toBe(true);
    expect(sides.map((side) => side.won)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
  });

  test("keeps the viewer with their own duo", () => {
    const sides = sidesOf(match, viewerOf(match));
    const second = sides.at(1);
    expect(
      second?.participants.map((participant) => participant.selectedPlayer),
    ).toEqual([true, false]);
  });

  test("a friend is the duo partner, not a player of another duo", () => {
    const viewer = viewerOf(match);
    const friends = friendsOf(match, viewer);
    expect(friends.map((friend) => friend.subteamId)).toEqual([
      viewer.subteamId,
    ]);
  });

  test("renders one placement and one win badge per duo", () => {
    const html = render(detail);
    expect(html).toContain("All duos");
    expect(html).not.toContain("Both teams");
    expect(html).not.toContain("Your team");
    for (const place of ["1st", "2nd", "3rd", "4th", "5th", "8th"]) {
      expect(html).toContain(`${place} place`);
    }
    expect(html.split(">Won<")).toHaveLength(5);
    expect(html.indexOf("1st place")).toBeLessThan(html.indexOf("2nd place"));
    expect(html.indexOf("2nd place")).toBeLessThan(html.indexOf("3rd place"));
  });

  test("a game without Arena subteams keeps its two teams", () => {
    const sides = sidesOf(
      matchDetailFixture().match,
      viewerOf(matchDetailFixture().match),
    );
    expect(sides.map((side) => side.title)).toEqual([
      "Your team",
      "Their team",
    ]);
  });
});

describe("ordinals", () => {
  test("write the suffix English uses", () => {
    expect(
      [1, 2, 3, 4, 8, 11, 12, 13, 21, 22].map((value) => ordinal(value)),
    ).toEqual([
      "1st",
      "2nd",
      "3rd",
      "4th",
      "8th",
      "11th",
      "12th",
      "13th",
      "21st",
      "22nd",
    ]);
  });
});
