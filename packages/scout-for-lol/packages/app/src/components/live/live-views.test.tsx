import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test, vi } from "vitest";
import { LiveGameView } from "#src/components/live/live-game-view.tsx";
import { LiveListView } from "#src/components/live/live-list-view.tsx";
import {
  LiveMatchupBody,
  LiveMatchupPanel,
} from "#src/components/live/live-matchup.tsx";
import { matchupFixture } from "#src/lib/matchup/matchup-fixtures.ts";
import {
  LiveGameGone,
  LiveUnavailable,
} from "#src/components/live/live-shell.tsx";
import {
  LIVE_NOW,
  liveGameFixture,
  liveListFixture,
  twoFriendsFixture,
} from "#src/lib/live/live-fixtures.ts";
import type { LiveGameData } from "#src/lib/live/live-game.ts";
import { liveMatchupOf, liveMatchupTip } from "#src/lib/live/live-matchup.ts";
import { tipsFileFor } from "#src/lib/tips/tips-fixtures.ts";

function render(element: React.ReactElement): string {
  return renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);
}

function text(html: string): string {
  return html
    .replaceAll(/<[^>]+>/g, " ")
    .replaceAll("&#x27;", "'")
    .replaceAll(/\s+/g, " ");
}

function game(overrides?: Partial<LiveGameData>): string {
  return render(
    <LiveGameView
      game={liveGameFixture(overrides)}
      now={LIVE_NOW}
      matchup={null}
    />,
  );
}

describe("LiveGameView", () => {
  test("opens on who is playing what, and for how long", () => {
    const words = text(game());
    expect(words).toContain("RiverQuartz");
    expect(words).toContain("In a game now");
    expect(words).toContain(
      "Playing Ahri in mid against Syndra, 6 minutes in.",
    );
    expect(words).toContain("A Ranked Solo game.");
  });

  test("lists both teams with the friend marked and linked", () => {
    const html = game();
    const words = text(html);
    expect(words).toContain("RiverQuartz's team");
    expect(words).toContain("Their team");
    expect(words).toContain("Ironbark#NA1");
    expect(words).toContain("Oddfellow#NA1");
    expect(words).toContain("Friend");
    expect(html).toContain('href="/players/7"');
    // Ten players, ten champion faces in the lobby rows.
    expect(html.match(/scout-face__image/g)?.length).toBeGreaterThanOrEqual(10);
  });

  test("shows a rank where one is known and none where it is not", () => {
    const words = text(game());
    expect(words).toContain("Emerald III");
    expect(words).toContain("Platinum I");
    // A stranger's rank is the one read since detection.
    expect(words).toContain("Emerald I");
    expect(words).not.toContain("Unranked");
  });

  test("draws each player's spells and keystone", () => {
    const html = game();
    expect(html.match(/alt="Flash"/g)).toHaveLength(10);
    expect(html).toContain('alt="Electrocute"');
    expect(html).toContain('alt="Conqueror"');
  });

  test("says who to watch, and that it updates when the game ends", () => {
    const words = text(game());
    expect(words).toContain("Who to watch");
    expect(words).toContain("Their jungler, Hushwing , has won 5 in a row.");
    expect(words).toContain("Updates when the game ends.");
  });

  test("leaves the watch section out when nothing was read", () => {
    const quiet = liveGameFixture();
    const words = text(
      render(
        <LiveGameView
          now={LIVE_NOW}
          matchup={null}
          game={{
            ...quiet,
            participants: quiet.participants.map((participant) => ({
              ...participant,
              recentForm: null,
            })),
          }}
        />,
      ),
    );
    expect(words).not.toContain("Who to watch");
  });

  test("a game that is over says so and stops promising an update", () => {
    const words = text(game({ ended: true }));
    expect(words).toContain("Game over");
    expect(words).toContain("Played Ahri in mid against Syndra.");
    expect(words).not.toContain("Updates when the game ends.");
  });

  test("names the champion in the friend's panel, with a way to their profile", () => {
    const html = game();
    expect(text(html)).toContain("RiverQuartz on Ahri");
    expect(text(html)).toContain("See profile");
    expect(text(html)).toContain("Emerald I");
  });

  test("states the friend's record on their champion, and their lane when it is known", () => {
    const words = text(
      render(
        <LiveGameView
          game={liveGameFixture()}
          now={LIVE_NOW}
          matchup={null}
          friendRecord={{
            record: "Won 65% of 34 games.",
            lane: "Ahead at 15 minutes in 62% of them.",
          }}
        />,
      ),
    );
    expect(words).toContain(
      "Won 65% of 34 games. Ahead at 15 minutes in 62% of them.",
    );
  });

  test("states only the record while the lake has no lane data, with no note", () => {
    const words = text(
      render(
        <LiveGameView
          game={liveGameFixture()}
          now={LIVE_NOW}
          matchup={null}
          friendRecord={{ record: "Won 65% of 34 games." }}
        />,
      ),
    );
    expect(words).toContain("Won 65% of 34 games.");
    expect(words).not.toMatch(/ahead at 15|lane data|not available/i);
  });

  test("has no record line until one is read", () => {
    expect(text(game())).not.toMatch(/Won \d+% of/);
  });

  test("two friends share a panel of rows", () => {
    const html = render(
      <LiveGameView game={twoFriendsFixture()} now={LIVE_NOW} matchup={null} />,
    );
    const words = text(html);
    expect(words).toContain("Friends in this game");
    expect(words).toContain("In a game now, as Garen, top");
    expect(words).toContain("In a game now, as Ahri, mid");
    expect(words).toContain("Quillon and RiverQuartz's game");
  });

  test("never writes a sentence about the page itself", () => {
    const words = text(game());
    for (const narration of [
      "This page",
      "Everyone in the game",
      "sorted",
      "Worked out from",
    ]) {
      expect(words).not.toContain(narration);
    }
  });
});

describe("LiveMatchupPanel", () => {
  const matchup = liveMatchupOf(liveGameFixture());
  if (matchup === undefined) throw new Error("The fixture has a matchup");

  test("shows the lane, one tip and the way to the Matchup page", async () => {
    const tip = liveMatchupTip(matchup, await tipsFileFor("Ahri"));
    const html = render(
      <LiveMatchupPanel
        matchup={matchup}
        line={{
          lead: "You've won 1 of 5",
          sub: "Ahead at 15 minutes in 1 of 5.",
        }}
        tip={tip}
      />,
    );
    const words = text(html);
    expect(words).toContain("The matchup");
    expect(words).toContain("You've won 1 of 5");
    expect(words).toContain("Ahead at 15 minutes in 1 of 5.");
    expect(words).toContain("How to play Ahri into Syndra");
    expect(html).toContain('href="/champions/103/middle/vs/134"');
    expect(html.match(/scout-generated-tips__tip/g)).toHaveLength(1);
    expect(words).toContain(tip?.text.slice(0, 20));
  });

  test("without the lane results it shows the tip alone", async () => {
    const tip = liveMatchupTip(matchup, await tipsFileFor("Ahri"));
    const html = render(
      <LiveMatchupPanel matchup={matchup} line={undefined} tip={tip} />,
    );
    expect(text(html)).toContain("The matchup");
    expect(html).toContain("scout-generated-tips__tip");
    expect(html).not.toContain("won ");
  });

  test("without a tip it shows the lane alone", () => {
    const html = render(
      <LiveMatchupPanel
        matchup={matchup}
        line={{ lead: "You've won 1 of 5" }}
        tip={undefined}
      />,
    );
    expect(text(html)).toContain("You've won 1 of 5");
    expect(html).not.toContain("scout-generated-tips");
  });

  test("sits in the lobby page's wide column", async () => {
    const tip = liveMatchupTip(matchup, await tipsFileFor("Ahri"));
    const html = render(
      <LiveGameView
        game={liveGameFixture()}
        now={LIVE_NOW}
        matchup={
          <LiveMatchupPanel matchup={matchup} line={undefined} tip={tip} />
        }
      />,
    );
    expect(html.indexOf("The matchup")).toBeLessThan(
      html.indexOf("Who to watch"),
    );
  });
});

function lobby(body: React.ReactElement): string {
  return render(
    <LiveGameView game={liveGameFixture()} now={LIVE_NOW} matchup={body} />,
  );
}

describe("a lobby whose tips did not arrive", () => {
  const matchup = liveMatchupOf(liveGameFixture());
  if (matchup === undefined) throw new Error("The fixture has a matchup");
  // What useChampionTips answers once the download failed (see its tests).
  const failed = { pending: false, files: [undefined] };

  test("still shows the lane's record in the panel", () => {
    const html = lobby(
      <LiveMatchupBody
        matchup={matchup}
        tips={failed}
        record={{ pending: false, data: matchupFixture() }}
      />,
    );
    const words = text(html);
    expect(words).toContain("The matchup");
    expect(words).toContain("You've won 1 of 5");
    expect(words).toContain("How to play Ahri into Syndra");
    expect(html).not.toContain("scout-generated-tips");
    expect(words).toContain("Both teams");
  });

  test("with no record either it shows no panel and the lobby is whole", () => {
    const html = lobby(
      <LiveMatchupBody
        matchup={matchup}
        tips={failed}
        record={{ pending: false, data: undefined }}
      />,
    );
    expect(text(html)).not.toContain("The matchup");
    expect(text(html)).toContain("Playing Ahri in mid against Syndra");
    expect(text(html)).toContain("Both teams");
  });

  test("while the reads are pending it shows no panel", () => {
    const record = { pending: false, data: matchupFixture() };
    expect(
      lobby(
        <LiveMatchupBody
          matchup={matchup}
          tips={{ pending: true, files: [undefined] }}
          record={record}
        />,
      ),
    ).not.toContain("The matchup");
    expect(
      lobby(
        <LiveMatchupBody
          matchup={matchup}
          tips={failed}
          record={{ pending: true, data: undefined }}
        />,
      ),
    ).not.toContain("The matchup");
  });
});

describe("LiveListView", () => {
  test("names who is playing and links each game to its lobby", () => {
    const html = render(
      <LiveListView list={liveListFixture()} now={LIVE_NOW} />,
    );
    const words = text(html);
    expect(words).toContain(
      "RiverQuartz and 2 friends are in a game right now.",
    );
    expect(words).toContain("Ranked Solo, 6 minutes in");
    expect(words).toContain("ARAM, 1 minute in");
    expect(words).toContain("In a game now, as Ahri in mid");
    expect(html).toContain('href="/live/NA1_5500000777"');
    expect(html).toContain('href="/live/NA1_5500000778"');
    expect(words).toContain("Watch the lobby");
  });

  test("names each game's region by who is in it when the queue and clock match", () => {
    const [first, second] = liveListFixture().games;
    if (first === undefined || second === undefined) {
      throw new Error("The list fixture needs two games");
    }
    const alike = [
      first,
      { ...second, queueId: first.queueId, startedAt: first.startedAt },
    ];
    const html = render(
      <LiveListView
        list={{ servers: "available", games: alike }}
        now={LIVE_NOW}
      />,
    );
    const names = [...html.matchAll(/<section aria-label="([^"]+)"/g)].map(
      (match) => match[1],
    );
    expect(names).toEqual([
      "RiverQuartz, Ranked Solo",
      "Quillon and Halcyon, Ranked Solo",
    ]);
    expect(new Set(names).size).toBe(names.length);
    // The visible headings are the same line; the regions still differ.
    expect(html.match(/Ranked Solo, 6 minutes in/g)).toHaveLength(2);
  });

  test("with nobody in a game it says so and lists nothing", () => {
    const html = render(
      <LiveListView
        list={{ servers: "available", games: [] }}
        now={LIVE_NOW}
      />,
    );
    expect(text(html)).toContain("No friends are in a game right now.");
    expect(html).not.toContain("/live/");
  });

  test("an outage is not worded as nobody being in a game", () => {
    const words = text(
      render(
        <LiveListView
          list={{ servers: "unavailable", games: [] }}
          now={LIVE_NOW}
        />,
      ),
    );
    expect(words).toContain("reach your servers right now.");
    expect(words).not.toContain("No friends");
  });
});

describe("the states around the pages", () => {
  test("an unreadable page offers a retry and a way out", () => {
    const words = text(
      render(
        <LiveUnavailable title="Live games unavailable" onRetry={vi.fn()} />,
      ),
    );
    expect(words).toContain("Live games unavailable");
    expect(words).toContain("Retry");
    expect(words).toContain("Players");
  });

  test("a game that is gone points back to the live list", () => {
    const html = render(<LiveGameGone />);
    expect(text(html)).toContain("This game is no longer available");
    expect(html).toContain('href="/live"');
  });
});
