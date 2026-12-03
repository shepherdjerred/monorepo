import type { ReactElement, ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test, vi } from "vitest";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  MatchupTipsPanel,
  MatchupTipsSection,
} from "#src/components/matchup/matchup-tips-panel.tsx";
import {
  MatchupGone,
  MatchupUnavailable,
} from "#src/components/matchup/matchup-shell.tsx";
import {
  MatchupRecords,
  MatchupView,
} from "#src/components/matchup/matchup-view.tsx";
import { matchupFixture, NOW_MS } from "#src/lib/matchup/matchup-fixtures.ts";
import type { MatchupOutput } from "#src/lib/matchup/matchup-page.ts";
import {
  loadChampionTips,
  matchupTips,
  TipsContractError,
} from "#src/lib/matchup/matchup-tips.ts";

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

function view(options?: { records?: ReactNode }): string {
  return render(
    <MatchupView
      champion={{ championId: 103, name: "Ahri" }}
      opponent={{ championId: 134, name: "Syndra" }}
      lane="middle"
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

  test("the pressed side is the viewer's, the other is the same matchup from there", () => {
    const html = view();
    expect(html).toContain('aria-pressed="true"');
    expect(html).toContain('href="/champions/134/middle/vs/103"');
    expect(html).toContain('href="/champions/103"');
  });

  test("names no Scout statistic the endpoint does not give it", () => {
    const words = text(view());
    expect(words).not.toContain("wins");
    expect(words).not.toContain("patch");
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
  });

  test("a matchup nobody has played shows no panels", () => {
    const empty = { games: 0, wins: 0, ahead15: { games: 0, ahead: 0 } };
    expect(
      records(matchupFixture({ you: empty, friends: empty, recent: [] })),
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
      champion: {
        key: "Ahri",
        name: "Ahri",
        file: await loadChampionTips("Ahri"),
      },
      opponent: {
        key: "Zed",
        name: "Zed",
        file: await loadChampionTips("Zed"),
      },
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

function NOOP(): void {
  // A rejected query is the state under test, not a failure of it.
}

describe("MatchupTipsSection", () => {
  const sides = {
    champion: { key: "Ahri", name: "Ahri" },
    opponent: { key: "Zed", name: "Zed" },
    lane: "middle",
  } as const;

  /** The section as the page renders it once its tips query has settled with `failure`. */
  async function renderAfter(failure: Error): Promise<string> {
    // The server render must read the failure already settled, not refetch it.
    const client = new QueryClient({
      defaultOptions: { queries: { retryOnMount: false } },
    });
    await client
      .query({
        queryKey: ["matchup-tips", "Ahri", "Zed", "middle"],
        queryFn: () => Promise.reject(failure),
        retry: false,
      })
      .catch(NOOP);
    return render(
      <QueryClientProvider client={client}>
        <MatchupTipsSection {...sides} />
      </QueryClientProvider>,
    );
  }

  test("a tips file that declares another champion fails the page loudly", async () => {
    await expect(
      renderAfter(new TipsContractError("Tips file Ahri.json holds Zed")),
    ).rejects.toThrow("Tips file Ahri.json holds Zed");
  });

  test("a download that did not finish leaves the page without tips", async () => {
    expect(await renderAfter(new TypeError("Failed to fetch"))).toBe("");
  });
});
