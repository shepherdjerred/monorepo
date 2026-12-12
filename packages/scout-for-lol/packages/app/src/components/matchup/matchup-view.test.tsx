import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test, vi } from "vitest";
import { MatchupTipsPanel } from "#src/components/matchup/matchup-tips-panel.tsx";
import {
  MatchupGone,
  MatchupUnavailable,
} from "#src/components/matchup/matchup-shell.tsx";
import {
  MatchupRecords,
  MatchupView,
} from "#src/components/matchup/matchup-view.tsx";
import { matchupFixture, NOW_MS } from "#src/lib/matchup/matchup-fixtures.ts";
import type { PublicHero } from "#src/lib/matchup/public-matchup.ts";
import type { MatchupOutput } from "#src/lib/matchup/matchup-page.ts";
import { matchupTips } from "#src/lib/tips/tip-selection.ts";
import { tipSide } from "#src/lib/tips/tips-fixtures.ts";

const retry = vi.fn();

function render(element: ReactElement): string {
  return renderToStaticMarkup(<MemoryRouter>{element}</MemoryRouter>);
}

/** What a reader sees: the markup with its tags gone and spaces collapsed. */
function text(html: string): string {
  const withoutTags = html.replaceAll(/<[^>]+>/g, " ");
  return withoutTags.replaceAll("&#x27;", "'").replaceAll(/\s{2,}/g, " ");
}

function records(matchup: MatchupOutput): string {
  return render(
    <MatchupRecords matchup={matchup} championId={103} nowMs={NOW_MS} />,
  );
}

function standingsOf(ahead: number, behind: number) {
  return {
    ahead: { games: ahead, wins: ahead },
    even: { games: 0, wins: 0 },
    behind: { games: behind, wins: 0 },
  };
}

function view(options?: { records?: ReactNode; hero?: PublicHero }): string {
  return render(
    <MatchupView
      champion={{ championId: 103, name: "Ahri" }}
      opponent={{ championId: 134, name: "Syndra" }}
      lane="middle"
      hero={options?.hero}
      records={options?.records ?? null}
      tips={null}
    />,
  );
}

describe("MatchupView", () => {
  test("opens on the two champions, the side you play and the lane", () => {
    const words = text(view());
    expect(words).toContain("Ahri against Syndra");
    expect(words).toContain("I'm playing Ahri");
    expect(words).toContain("I'm playing Syndra");
    expect(words).toContain("Change matchup");
    expect(words).toContain("Mid lane");
  });

  test("mirrors the art that faces away so the two champions face each other", () => {
    // Ahri's splash faces left, so on the left side it is flipped to look
    // right; Syndra's also faces left, which is already toward the middle.
    const html = view();
    expect(html).toMatch(/data-side="start" data-mirrored="true"/);
    expect(html).toMatch(/data-side="end" data-mirrored="false"/);
  });

  test("the pressed side is the viewer's, the other is the same matchup from there", () => {
    const html = view();
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('href="/champions/134/middle/vs/103"');
    expect(html).toContain('href="/champions/103"');
  });

  test("names no public figure the meta does not hold for the pair", () => {
    const words = text(view());
    expect(words).not.toContain("wins");
    expect(words).not.toContain("patch");
    expect(words).not.toContain("edge");
  });

  test("states the public win rate with its games, patch, queue and bracket when the meta holds the pair", () => {
    const words = text(
      view({
        hero: {
          lead: "Syndra has the edge.",
          sub: "Ahri wins 47.8% of 1,050 games against Syndra.",
          context:
            "Mid lane, on patch 16.23, Ranked Solo/Duo, Emerald to Diamond.",
        },
      }),
    );
    expect(words).toContain("Syndra has the edge.");
    expect(words).toContain("Ahri wins 47.8% of 1,050 games against Syndra.");
    expect(words).toContain(
      "Mid lane, on patch 16.23, Ranked Solo/Duo, Emerald to Diamond.",
    );
    // The plain lane line gives way to the one that states the window.
    expect(words).not.toContain("Mid lane Ahri");
  });
});

describe("MatchupRecords", () => {
  test("shows the viewer's record, their newest games and the friends' record", () => {
    const words = text(records(matchupFixture()));
    expect(words).toContain("Your games");
    expect(words).toContain("You've won 1 of 5");
    expect(words).toContain("Ahead at 15 minutes in 1 of 5.");
    expect(words).toContain("Lost as Ahri, 4/5/5, −19 LP");
    expect(words).toContain("2 days ago, behind at 15 minutes");
    expect(words).toContain("Won as Ahri, 8/3/7, +20 LP");
    expect(words).toContain("Friends");
    expect(words).toContain("Friends have won 3 of 8");
    expect(words).toContain("Ahead at 15 minutes in 5 of 7.");
  });

  test("shows the lane at 15 minutes over everyone's games, with the games it rests on", () => {
    const html = records(matchupFixture());
    const words = text(html);
    expect(words).toContain("In lane");
    // 5 of 12 is too few games to call the lane either way.
    expect(words).toContain("Neither side usually gets ahead");
    expect(words).toContain("Ahri is ahead at 15 minutes in your servers");
    expect(words).toContain("41.7%");
    expect(words).toContain("of 12 games");
    expect(html).toContain("scout-win-rate");
    expect(html).toContain("50%, even");
  });

  test("says what the lane says about the result, with each count", () => {
    const words = text(records(matchupFixture()));
    expect(words).toContain("What the numbers say");
    expect(words).toContain(
      "Ahri won 4 of 5 when ahead at 15 minutes and 1 of 6 when behind.",
    );
  });

  test("names the side that usually gets ahead when the games say so", () => {
    expect(
      text(records(matchupFixture({ standings: standingsOf(20, 60) }))),
    ).toContain("Syndra usually gets ahead");
    expect(
      text(records(matchupFixture({ standings: standingsOf(60, 20) }))),
    ).toContain("Ahri usually gets ahead");
  });

  test("games that were even do not give the opponent the edge", () => {
    const words = text(
      records(
        matchupFixture({
          standings: {
            ahead: { games: 0, wins: 0 },
            even: { games: 4, wins: 2 },
            behind: { games: 0, wins: 0 },
          },
        }),
      ),
    );
    expect(words).toContain("Neither side usually gets ahead");
    expect(words).not.toContain("Syndra usually gets ahead");
  });

  test("names no edge when the lane is too close to call", () => {
    const words = text(
      records(
        matchupFixture({
          standings: {
            ahead: { games: 3, wins: 2 },
            even: { games: 0, wins: 0 },
            behind: { games: 3, wins: 1 },
          },
        }),
      ),
    );
    expect(words).toContain("Neither side usually gets ahead");
    expect(words).toContain("of 6 games");
  });

  test("a lane with no games ahead or behind states only what it has", () => {
    const words = text(
      records(
        matchupFixture({
          standings: {
            ahead: { games: 2, wins: 2 },
            even: { games: 0, wins: 0 },
            behind: { games: 0, wins: 0 },
          },
        }),
      ),
    );
    expect(words).toContain("Ahri won 2 of 2 when ahead at 15 minutes.");
    expect(words).not.toContain("when behind");
  });

  test("with no game that has a checkpoint there is no lane panel and no numbers", () => {
    const none = { games: 0, wins: 0 };
    const words = text(
      records(
        matchupFixture({
          standings: { ahead: none, even: none, behind: none },
        }),
      ),
    );
    expect(words).not.toContain("In lane");
    expect(words).not.toContain("What the numbers say");
    expect(words).toContain("Your games");
  });

  test("each of the viewer's games opens on its Match page", () => {
    const html = records(matchupFixture());
    expect(html).toContain('href="/players/3/matches/NA1_5500000101"');
    expect(html).toContain('href="/players/3/matches/NA1_5500000103"');
  });

  test("a game with no 15:00 frame has no standing and no LP change", () => {
    const words = text(records(matchupFixture()));
    expect(words).toContain("Lost as Ahri, 8/3/7 2 weeks ago");
  });

  test("while the lake has no lane data there is nothing to show, and no error", () => {
    const html = records({ status: "unavailable", reason: "lane-data" });
    expect(html).toBe("");
    expect(
      view({
        records: records({ status: "unavailable", reason: "lane-data" }),
      }),
    ).not.toMatch(/In lane|lane data|not available/);
  });

  test("a matchup nobody has played shows no panels", () => {
    const empty = { games: 0, wins: 0, ahead15: { games: 0, ahead: 0 } };
    const none = { games: 0, wins: 0 };
    expect(
      records(
        matchupFixture({
          you: empty,
          friends: empty,
          recent: [],
          standings: { ahead: none, even: none, behind: none },
        }),
      ),
    ).toBe("");
  });

  test("friends who played it without the viewer keep their panel alone", () => {
    const words = text(
      records(
        matchupFixture({
          you: { games: 0, wins: 0, ahead15: { games: 0, ahead: 0 } },
          recent: [],
        }),
      ),
    );
    expect(words).not.toContain("Your games");
    expect(words).toContain("Friends have won 3 of 8");
  });

  test("leaves out the ahead line for a tally with no 15:00 frames", () => {
    const words = text(
      records(
        matchupFixture({
          friends: { games: 4, wins: 2, ahead15: { games: 0, ahead: 0 } },
        }),
      ),
    );
    expect(words).toContain("Friends have won 2 of 4");
    expect(words).not.toContain("in 5 of 7");
  });
});

describe("states", () => {
  test("a failed read offers the retry", () => {
    const words = text(render(<MatchupUnavailable onRetry={retry} />));
    expect(words).toContain("This matchup could not be loaded");
    expect(words).toContain("Retry");
  });

  test("a champion that does not exist is not available", () => {
    expect(text(render(<MatchupGone />))).toContain(
      "This matchup is not available",
    );
  });
});

describe("MatchupTipsPanel", () => {
  test("lists the tips and closes the other side's under them", async () => {
    const tips = matchupTips({
      champion: await tipSide("Ahri"),
      opponent: await tipSide("Zed"),
      lane: "middle",
    });
    if (tips === undefined) throw new Error("Ahri into Zed has tips");
    const html = render(<MatchupTipsPanel tips={tips} />);
    expect(text(html)).toContain("Scout's tips");
    expect(text(html)).toContain("Playing Zed into Ahri");
    expect(html).toContain("<details");
    expect(html).not.toContain("<details open");
  });
});
