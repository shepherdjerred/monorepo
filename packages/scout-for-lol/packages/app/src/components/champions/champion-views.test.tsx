import { RiotMatchIdSchema } from "@scout-for-lol/data";
import type { ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { MemoryRouter } from "react-router";
import { describe, expect, test } from "vitest";
import { MatchupsPanel } from "#src/components/champions/champion-matchups.tsx";
import {
  ChampionPlaying,
  ChampionPlayingSection,
} from "#src/components/champions/champion-playing.tsx";
import { ChampionView } from "#src/components/champions/champion-view.tsx";
import {
  ChampionsIndexView,
  type ChampionsIndexData,
} from "#src/components/champions/champions-index-view.tsx";
import {
  MIDNIGHT_SCRIMS,
  RIFT_STUDY_GROUP,
  comparisonRow,
  indexChampion,
  matchupEntry,
  matchupTally,
} from "#src/lib/champions/champion-fixtures.ts";
import { generalTips } from "#src/lib/tips/tip-selection.ts";
import {
  clientWithFailedTips,
  tipsFileFor,
} from "#src/lib/tips/tips-fixtures.ts";

function render(node: ReactNode): string {
  return renderToStaticMarkup(<MemoryRouter>{node}</MemoryRouter>);
}

const SERVERS = [
  { guildId: RIFT_STUDY_GROUP, name: "Rift Study Group" },
  { guildId: MIDNIGHT_SCRIMS, name: "Midnight Scrims" },
];

function indexData(champions: ChampionsIndexData["champions"]) {
  return {
    qualifyingGames: 10,
    availableGuilds: SERVERS,
    servers: "available" as const,
    champions,
  };
}

function NOOP(): void {
  // A handler the test never fires.
}

describe("ChampionsIndexView", () => {
  const champions = [
    indexChampion({
      bestFriend: {
        playerId: 2,
        alias: "RiverQuartz",
        guilds: [],
        games: 34,
        wins: 22,
        winRate: 22 / 34,
        qualified: true,
      },
      you: { games: 8, wins: 6, winRate: 0.75, lastPlayedMs: 0 },
    }),
    indexChampion({
      championId: 157,
      name: "Yasuo",
      friendCount: 5,
      you: { games: 3, wins: 1, winRate: 1 / 3, lastPlayedMs: 0 },
    }),
  ];

  test("shows the hero, the viewer's champions and the friends' picks", () => {
    const html = render(
      <ChampionsIndexView
        data={indexData(champions)}
        guildIds={undefined}
        onGuildIds={NOOP}
        find=""
        onFind={NOOP}
      />,
    );
    expect(html).toContain("Ahri is the favourite in your servers.");
    expect(html).toContain(
      "6 friends play Ahri, and RiverQuartz is the best of them at 64.7%.",
    );
    expect(html).toContain("Yours");
    expect(html).toContain("8 games");
    expect(html).toContain("Small sample");
    expect(html).toContain("Popular with your friends");
    expect(html).toContain("Played by 5 friends");
    expect(html).toContain('href="/champions/157"');
    expect(html).toContain('aria-label="Which servers to include"');
    expect(html).toContain('aria-pressed="true"');
  });

  test("a search narrows the picks and says so when nothing matches", () => {
    const html = render(
      <ChampionsIndexView
        data={indexData(champions)}
        guildIds={undefined}
        onGuildIds={NOOP}
        find="zzz"
        onFind={NOOP}
      />,
    );
    expect(html).toContain("No champions match.");
    expect(html).not.toContain("Played by 5 friends");
  });

  test("is an empty page, with the servers still choosable, when nobody has played", () => {
    const html = render(
      <ChampionsIndexView
        data={indexData([])}
        guildIds={[RIFT_STUDY_GROUP]}
        onGuildIds={NOOP}
        find=""
        onFind={NOOP}
      />,
    );
    expect(html).toContain("No champion games yet");
    expect(html).toContain("Midnight Scrims");
    expect(html).not.toContain("Popular with your friends");
  });

  test("leaves out the lines that explain the page", () => {
    const html = render(
      <ChampionsIndexView
        data={indexData(champions)}
        guildIds={undefined}
        onGuildIds={NOOP}
        find=""
        onFind={NOOP}
      />,
    );
    expect(html).not.toContain("From your last");
    expect(html).not.toContain("What most of your friends play");
  });
});

describe("ChampionView", () => {
  const last10 = Array.from({ length: 10 }, (_, index) => ({
    matchId: RiotMatchIdSchema.parse(
      `NA1_58000000${index.toString().padStart(2, "0")}`,
    ),
    win: index < 7,
    playedAtMs: index,
  }));
  const qualified = [
    comparisonRow({ last10 }),
    comparisonRow({
      playerId: 2,
      alias: "Northstar",
      viewerLinked: true,
      games: 41,
      wins: 25,
      winRate: 25 / 41,
      last10,
    }),
  ];
  const small = [
    comparisonRow({
      playerId: 3,
      alias: "Oakheart",
      games: 7,
      wins: 5,
      losses: 2,
      winRate: 5 / 7,
    }),
  ];

  function view(overrides: {
    qualified?: typeof qualified;
    small?: typeof small;
    mastery?: ReactNode;
    tips?: ReactNode;
    serversState?: "available" | "unavailable";
  }) {
    return render(
      <ChampionView
        championId={103}
        name="Ahri"
        qualifyingGames={10}
        qualified={overrides.qualified ?? qualified}
        small={overrides.small ?? small}
        truncated={false}
        sharesServer
        serversState={overrides.serversState ?? "available"}
        servers={null}
        matchups={null}
        mastery={overrides.mastery ?? null}
        tips={overrides.tips ?? null}
      />,
    );
  }

  test("an outage is not worded as nobody having played", () => {
    const html = view({
      qualified: [],
      small: [],
      serversState: "unavailable",
    });
    expect(html).toContain("reach your servers right now.");
    expect(html).not.toMatch(/Nobody|have not played/u);
    expect(view({ serversState: "unavailable" })).toContain(
      "reach your servers right now.",
    );
  });

  test("ranks friends with games, form and win rate, and lists who is warming up", () => {
    const html = view({});
    expect(html).toContain("Who&#x27;s best on Ahri");
    expect(html).toContain(
      "You have the 2nd best win rate of 2 in your servers.",
    );
    expect(html).toContain("34 games");
    expect(html).toContain("Won 7 of the last 10");
    expect(html).toContain('data-you="true"');
    expect(html).toContain("Still warming up");
    expect(html).toContain("5 wins, 2 losses");
    expect(html).toContain('href="/players/1"');
    expect(html).toContain("Change champion");
  });

  test("states who is ahead at 15 minutes most often under the ranking", () => {
    const html = view({
      qualified: [
        comparisonRow({
          alias: "RiverQuartz",
          ahead15: { games: 34, ahead: 21 },
        }),
        comparisonRow({
          playerId: 2,
          alias: "Northstar",
          viewerLinked: true,
          ahead15: { games: 39, ahead: 23 },
        }),
      ],
    });
    expect(html).toContain(
      "RiverQuartz is ahead at 15 minutes most often, in 61.8% of 34 games. You&#x27;re next, with 59.0% of 39.",
    );
  });

  test("leaves the lane line out, with no note, while the lake has no lane data", () => {
    const html = view({
      qualified: [
        comparisonRow({ alias: "RiverQuartz", ahead15: null }),
        comparisonRow({ playerId: 2, alias: "Northstar", ahead15: null }),
      ],
    });
    expect(html).toContain("Who&#x27;s best on Ahri");
    expect(html).not.toContain("ahead at 15");
    expect(html).not.toMatch(/lane data|not available|rebuild/i);
  });

  test("a champion with no tips has no tips section", () => {
    const html = view({});
    expect(html).not.toMatch(/tips/i);
    expect(html).not.toContain("How your friends build");
    expect(html).not.toContain("Playing Ahri");
  });

  test("shows the tips in the side column", async () => {
    const tips = generalTips(await tipsFileFor("Ahri"), "middle");
    if (tips === undefined) throw new Error("Ahri has tips in mid");
    const html = view({
      small: [],
      tips: <ChampionPlaying name="Ahri" tips={tips} />,
    });
    expect(html).toContain("Playing Ahri in mid");
  });

  test("with nobody on the champion it is an empty page", () => {
    const html = view({ qualified: [], small: [] });
    expect(html).toContain("Nobody in your servers has played Ahri");
    expect(html).not.toContain("Who&#x27;s best");
  });
});

describe("a champion page whose tips did not arrive", () => {
  const small = [
    comparisonRow({
      playerId: 3,
      alias: "Oakheart",
      games: 7,
      wins: 5,
      winRate: 5 / 7,
    }),
  ];

  function pageWith(queryClient: QueryClient, side: boolean): string {
    return render(
      <QueryClientProvider client={queryClient}>
        <ChampionView
          championId={103}
          name="Ahri"
          qualifyingGames={10}
          qualified={[comparisonRow({})]}
          small={side ? small : []}
          truncated={false}
          sharesServer
          serversState="available"
          servers={null}
          matchups={null}
          mastery={null}
          tips={
            <ChampionPlayingSection
              championId={103}
              name="Ahri"
              lane="middle"
            />
          }
        />
      </QueryClientProvider>,
    );
  }

  test.each([
    ["a server error", 500],
    ["an unavailable origin", 503],
    ["a network that is down", 0],
  ])("renders fully without tips after %s", async (_, status) => {
    const html = pageWith(await clientWithFailedTips(["Ahri"], status), true);
    expect(html).toContain("Who&#x27;s best on Ahri");
    expect(html).toContain("Still warming up");
    expect(html).not.toContain("Playing Ahri");
    expect(html).not.toMatch(/could not be loaded|unavailable/i);
  });

  test("renders fully while the tips are still loading", () => {
    const html = pageWith(new QueryClient(), true);
    expect(html).toContain("Who&#x27;s best on Ahri");
    expect(html).not.toContain("Playing Ahri");
  });

  test("a champion with no tips file renders without tips and without an error", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["champion-tips", "Ahri"], null);
    const html = pageWith(queryClient, true);
    expect(html).toContain("Who&#x27;s best on Ahri");
    expect(html).not.toContain("Playing Ahri");
  });

  test("tips that arrive are added to the end of the side column, or of the one column", async () => {
    const queryClient = new QueryClient();
    queryClient.setQueryData(
      ["champion-tips", "Ahri"],
      await tipsFileFor("Ahri"),
    );
    const withSide = pageWith(queryClient, true);
    expect(withSide.indexOf("Still warming up")).toBeLessThan(
      withSide.indexOf("Playing Ahri in mid"),
    );
    const alone = pageWith(queryClient, false);
    expect(alone).toContain("Playing Ahri in mid");
    expect(alone).not.toContain("min-[1181px]:grid-cols-");
  });

  test("a tips file that breaks its contract is not hidden", () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retryOnMount: false } },
    });
    queryClient
      .getQueryCache()
      .build(queryClient, { queryKey: ["champion-tips", "Ahri"] })
      .setState({
        status: "error",
        error: new Error("holds tips for Zed, expected Ahri"),
        data: undefined,
        dataUpdateCount: 0,
        dataUpdatedAt: 0,
        errorUpdateCount: 1,
        errorUpdatedAt: Date.now(),
        fetchFailureCount: 1,
        fetchFailureReason: null,
        fetchMeta: null,
        isInvalidated: false,
        fetchStatus: "idle",
      });
    expect(() => pageWith(queryClient, true)).toThrow("expected Ahri");
  });
});

describe("ChampionPlaying", () => {
  test("lists the lane's tips led by their abilities, then the combos", async () => {
    const tips = generalTips(await tipsFileFor("Jax"), "top");
    if (tips === undefined) throw new Error("Jax has tips in top");
    const html = render(<ChampionPlaying name="Jax" tips={tips} />);
    expect(html).toContain("Playing Jax in top");
    expect(html.match(/scout-generated-tips__tip/g)?.length).toBe(
      tips.tips.length,
    );
    expect(html.match(/scout-combo-row"/g)?.length).toBe(tips.combos.length);
    expect(html.indexOf("scout-generated-tips")).toBeLessThan(
      html.indexOf("scout-combo-row"),
    );
  });

  test("a champion with no combos shows only its tips", async () => {
    const tips = generalTips(await tipsFileFor("Ahri"), "middle");
    if (tips === undefined) throw new Error("Ahri has tips in mid");
    const html = render(<ChampionPlaying name="Ahri" tips={tips} />);
    expect(html).toContain("scout-generated-tips");
    expect(html).not.toContain("scout-combo-row");
  });
});

describe("MatchupsPanel", () => {
  const AHRI_ID = 103;
  const matchups = [
    matchupEntry(157, "Yasuo", matchupTally(5, 6, 5, 6)),
    matchupEntry(134, "Syndra", matchupTally(1, 5, 1, 5)),
  ];

  test("labels ahead at 15 minutes with its own game count", () => {
    const html = render(
      <MatchupsPanel
        championId={AHRI_ID}
        matchups={matchups}
        lanes={["middle"]}
        lane="middle"
        onLane={NOOP}
      />,
    );
    expect(html).toContain("Good against Yasuo, rough against Syndra");
    expect(html).toContain("Won 5 of 6 games");
    expect(html).toContain("Ahead at 15 minutes in 5 of 6 lane games");
    expect(html).toContain("Does well against");
    expect(html).toContain("Has a hard time against");
    expect(html).not.toContain('aria-label="Lane"');
  });

  test("each matchup opens the Matchup page for the lane being shown", () => {
    const html = render(
      <MatchupsPanel
        championId={AHRI_ID}
        matchups={matchups}
        lanes={["middle", "top"]}
        lane="top"
        onLane={NOOP}
      />,
    );
    expect(html).toContain('href="/champions/103/top/vs/157"');
    expect(html).toContain('href="/champions/103/top/vs/134"');
  });

  test("offers the other lanes a champion plays", () => {
    const html = render(
      <MatchupsPanel
        championId={AHRI_ID}
        matchups={matchups}
        lanes={["middle", "top"]}
        lane="top"
        onLane={NOOP}
      />,
    );
    expect(html).toContain('aria-label="Lane"');
    expect(html).toContain("Mid");
    expect(html).toContain("Top");
  });

  test("shows nothing when the one lane has no matchup with enough games", () => {
    expect(
      render(
        <MatchupsPanel
          championId={AHRI_ID}
          matchups={[matchupEntry(1, "Annie", matchupTally(1, 2, 1, 2))]}
          lanes={["middle"]}
          lane="middle"
          onLane={NOOP}
        />,
      ),
    ).toBe("");
  });

  test("shows an expand toggle when more counted matchups exist than the 3+3 summary", () => {
    const many = [
      matchupEntry(157, "Yasuo", matchupTally(5, 6, 5, 6)),
      matchupEntry(84, "Akali", matchupTally(4, 5, 4, 5)),
      matchupEntry(105, "Fizz", matchupTally(4, 5, 3, 5)),
      matchupEntry(3, "Galio", matchupTally(3, 5, 3, 5)),
      matchupEntry(134, "Syndra", matchupTally(1, 5, 1, 5)),
    ];
    const html = render(
      <MatchupsPanel
        championId={AHRI_ID}
        matchups={many}
        lanes={["middle"]}
        lane="middle"
        onLane={NOOP}
      />,
    );
    expect(html).toContain("Show all 5 matchups");
    expect(html).toContain('aria-expanded="false"');
  });
});
