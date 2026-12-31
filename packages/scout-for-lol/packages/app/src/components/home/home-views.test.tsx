import type { ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import { HomeView } from "#src/components/home/home-view.tsx";
import { HOME_NOW, homeFixture, RIFT } from "#src/lib/home/home-fixtures.ts";
import type { HomeData } from "#src/lib/home/home-page.ts";

function render(element: ReactElement): string {
  return renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);
}

function text(html: string): string {
  return html
    .replaceAll(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll(/\s+/g, " ");
}

function home(overrides?: Partial<HomeData>): string {
  return render(<HomeView home={homeFixture(overrides)} now={HOME_NOW} />);
}

describe("HomeView", () => {
  test("opens on the greeting and the friend who is in a game", () => {
    const html = home();
    const words = text(html);
    expect(words).toContain("Hi, Northstar");
    expect(words).toContain("RiverQuartz is in a game right now.");
    expect(words).toContain("Playing Ahri in mid, 6 minutes in.");
    expect(html).toContain('href="/live/NA1_5500000777"');
    expect(words).toContain("Watch the lobby");
  });

  test("lists what friends did, each linking to the game or the person", () => {
    const html = home();
    const words = text(html);
    expect(words).toContain("RiverQuartz won as Jinx with you, 10/3/9");
    expect(words).toContain("TidalWren lost as Thresh, 1/4/18");
    expect(words).toContain("Oakheart is on a 6-game win streak");
    expect(words).toContain("Quillon got a pentakill as Yasuo");
    expect(words).toContain("Halcyon reached Platinum I");
    expect(words).toContain("2 hours ago");
    expect(html).toContain('href="/players/7/matches/NA1_5500000901"');
    expect(html).toContain('href="/players/9"');
  });

  test("shows five lines first and the rest under 'See the whole week'", () => {
    const html = home();
    expect(html.match(/<li>/g)).toHaveLength(5);
    expect(text(html)).toContain("See the whole week");
    expect(text(html)).not.toContain("Janna");
  });

  test("one chip per server, all on to begin with", () => {
    const html = home();
    expect(html).toContain('aria-label="Which servers to include"');
    expect(html.match(/aria-pressed="true"/g)).toHaveLength(2);
    expect(text(html)).toContain("Rift Study Group");
    expect(text(html)).toContain("Midnight Scrims");
  });

  test("a single server needs no chips", () => {
    const [first] = homeFixture().guilds;
    if (first === undefined) throw new Error("The fixture has a server");
    expect(home({ guilds: [first] })).not.toContain("Which servers to include");
  });

  test("the You panel, the climbers and the challenge sit beside the feed", () => {
    const words = text(home());
    expect(words).toContain("Won 12 of the last 20");
    expect(words).toContain("On a 3-game win streak.");
    expect(words).toContain("Emerald II");
    expect(words).toContain("Platinum I, 12 LP in Flex");
    expect(words).toContain("See your profile");
    expect(words).toContain("Climbing this week");
    expect(words).toContain("+63");
    expect(words).toContain("1 of 3 done");
    expect(words).toContain(
      "Win 3 games on a champion you haven't played this act.",
    );
  });

  test("the climbers link to the first server's ladder", () => {
    const html = home();
    expect(html).toContain(`href="/servers/${RIFT}"`);
    expect(text(html)).toContain("See the ladder");
  });

  test("leaves a card out rather than drawing it empty", () => {
    const words = text(
      home({ live: null, you: null, climbers: [], challenge: null }),
    );
    expect(words).toContain("Hi, Northstar");
    expect(words).not.toContain("Watch the lobby");
    expect(words).not.toContain("See your profile");
    expect(words).not.toContain("Climbing this week");
    expect(words).not.toContain("See the ladder");
    expect(words).not.toContain("Challenges");
  });

  test("says so when friends have done nothing this week", () => {
    expect(text(home({ feed: [] }))).toContain(
      "Nothing from your friends this week.",
    );
  });

  test("an outage says nothing about the friends' week", () => {
    const words = text(
      home({ servers: "unavailable", guilds: [], feed: [], challenge: null }),
    );
    expect(words).toContain("reach your servers right now.");
    expect(words).not.toContain("Nothing from your friends");
  });

  test("explains nothing about itself", () => {
    const words = text(home());
    for (const filler of [
      "What your friends",
      "sorted",
      "Whoever played",
      "The biggest climbs",
    ]) {
      expect(words).not.toContain(filler);
    }
  });
});
