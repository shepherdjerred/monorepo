import {
  type Champion,
  type CompletedMatch,
  DiscordAccountIdSchema,
  getExampleMatch,
  LeaguePuuidSchema,
} from "@scout-for-lol/data";
import { matchToSvg, standardReportHeight } from "#src/html/index.tsx";
import { hashSvg } from "#src/html/shared/test-fixtures.ts";
import { svgToPng } from "#src/html/svg-to-png.ts";
import { expect, test, vi } from "vitest";

// Each case performs a full Satori + resvg render. Whole-repo verification
// deliberately runs packages concurrently, so cold renders need CI headroom.
vi.setConfig({ testTimeout: 30_000 });

const TEST_RUNES = [
  // Keystone + 3 primary runes (Dark Harvest + domination tree)
  {
    id: 8128,
    name: "Dark Harvest",
    description: "Damaging a champion below 50% health deals adaptive damage",
  },
  {
    id: 8126,
    name: "Cheap Shot",
    description: "Deal bonus true damage to champions with impaired movement",
  },
  {
    id: 8138,
    name: "Eyeball Collection",
    description: "Collect eyeballs for champion takedowns",
  },
  {
    id: 8135,
    name: "Treasure Hunter",
    description: "Gain gold for unique champion takedowns",
  },
  // 2 secondary runes (from another tree)
  {
    id: 8345,
    name: "Biscuit Delivery",
    description: "Gain a biscuit every 2 min",
  },
  {
    id: 8347,
    name: "Cosmic Insight",
    description: "Gain CDR for summoner spells and items",
  },
];

function getMatch(): CompletedMatch {
  const example = getExampleMatch("unranked");
  if (example.queueType === "arena") {
    throw new Error("Expected CompletedMatch from getExampleMatch('unranked')");
  }
  const blueTeam = example.teams.blue.map((champion) => ({
    ...champion,
    runes: [...TEST_RUNES],
  }));
  const redTeam = example.teams.red.map((champion) => ({
    ...champion,
    runes: [...TEST_RUNES],
  }));
  const playerChampion = blueTeam[0];
  const laneOpponent = redTeam[0];
  const basePlayer = example.players[0];

  if (!playerChampion || !laneOpponent || !basePlayer) {
    throw new Error("Teams must have at least one player");
  }

  return {
    // Existing tests exercise the standard Report (non-ranked queues).
    // Ranked solo/flex routes to the new ranked-banner / ranked-square
    // designs, which have their own integration tests under
    // ranked-banner/ and ranked-square/.
    ...example,
    players: [
      {
        ...basePlayer,
        champion: playerChampion,
        laneOpponent,
      },
    ],
    teams: {
      blue: blueTeam,
      red: redTeam,
    },
  };
}

function zeroOutChampion(player: Champion): void {
  player.kills = 0;
  player.deaths = 0;
  player.assists = 0;
  player.items = [0, 0, 0, 0, 0, 0, 0];
  player.creepScore = 0;
  player.visionScore = 0;
  player.damage = 0;
  player.gold = 0;
  player.level = 0;
}

test("sanity check", async () => {
  const svg = await matchToSvg(getMatch());
  const png = await svgToPng(svg);
  await Bun.write(new URL("__snapshots__/match.png", import.meta.url), png);
  await Bun.write(new URL("__snapshots__/match.svg", import.meta.url), svg);

  const svgHash = hashSvg(svg);
  expect(svgHash).toMatchSnapshot();
}, 30_000);

test("no items test", async () => {
  const matchNoItems = getMatch();
  if (matchNoItems.players[0]?.champion) {
    matchNoItems.players[0].champion.items = [0, 0, 0, 0, 0, 0, 0];
  }
  matchNoItems.teams.blue.forEach(
    (player) => (player.items = [0, 0, 0, 0, 0, 0, 0]),
  );
  matchNoItems.teams.red.forEach(
    (player) => (player.items = [0, 0, 0, 0, 0, 0, 0]),
  );

  const svg = await matchToSvg(matchNoItems);
  const png = await svgToPng(svg);
  await Bun.write(
    new URL("__snapshots__/match_no_items.png", import.meta.url),
    png,
  );
  await Bun.write(
    new URL("__snapshots__/match_no_items.svg", import.meta.url),
    svg,
  );

  const svgHash = hashSvg(svg);
  expect(svgHash).toMatchSnapshot();
});

test("all fields zeroed out test", async () => {
  const matchZeroedOut = getMatch();
  matchZeroedOut.durationInSeconds = 0;
  matchZeroedOut.players.forEach((player) => {
    player.rankBeforeMatch = {
      wins: 0,
      losses: 0,
      tier: "iron",
      division: 4,
      lp: 0,
    };
    player.rankAfterMatch = {
      wins: 0,
      losses: 0,
      tier: "iron",
      division: 4,
      lp: 0,
    };
    player.wins = 0;
    player.losses = 0;

    zeroOutChampion(player.champion);
  });
  for (const player of [
    ...matchZeroedOut.teams.blue,
    ...matchZeroedOut.teams.red,
  ]) {
    zeroOutChampion(player);
  }

  const svg = await matchToSvg(matchZeroedOut);
  const png = await svgToPng(svg);
  await Bun.write(
    new URL("__snapshots__/match_zeroed_out.png", import.meta.url),
    png,
  );
  await Bun.write(
    new URL("__snapshots__/match_zeroed_out.svg", import.meta.url),
    svg,
  );
  const svgHash = hashSvg(svg);
  expect(svgHash).toMatchSnapshot();
});

test("no rank test", async () => {
  const matchNoRank = getMatch();
  matchNoRank.players.forEach((player) => {
    player.rankBeforeMatch = undefined;
    player.rankAfterMatch = undefined;
  });

  const svg = await matchToSvg(matchNoRank);
  const png = await svgToPng(svg);
  await Bun.write(
    new URL("__snapshots__/match_no_rank.png", import.meta.url),
    png,
  );

  await Bun.write(
    new URL("__snapshots__/match_no_rank.svg", import.meta.url),
    svg,
  );
  const svgHash = hashSvg(svg);
  expect(svgHash).toMatchSnapshot();
});

test("large values test", async () => {
  const matchLargeValues = getMatch();
  matchLargeValues.players.forEach((player) => {
    player.playerConfig.alias = "SummonerName12345";
    player.champion.championName = "Nunu & Willump";
    player.champion.kills = 45;
  });
  matchLargeValues.durationInSeconds = 3660; // 1 hour and 1 minute

  matchLargeValues.teams.blue.forEach((player) => {
    player.riotIdGameName = "SummonerName12345";
    player.championName = "Nunu & Willump";
    player.kills = 45;
    player.deaths = 40;
    player.assists = 50;
    player.items = [3031, 3031, 3031, 3031, 3031, 3031, 3031];
    player.creepScore = 999;
    player.visionScore = 500;
    player.damage = 999_999;
    player.gold = 500_000;
    player.level = 25;
  });

  matchLargeValues.teams.red.forEach((player) => {
    player.riotIdGameName = "SummonerName12345";
    player.championName = "Nunu & Willump";
    player.kills = 45;
    player.deaths = 0;
    player.assists = 50;
    player.items = [3031, 3031, 3031, 3031, 3031, 3031, 3031];
    player.creepScore = 999;
    player.visionScore = 500;
    player.damage = 999_999;
    player.gold = 500_000;
    player.level = 25;
  });

  const svg = await matchToSvg(matchLargeValues);
  const png = await svgToPng(svg);
  await Bun.write(
    new URL("__snapshots__/match_large_values.png", import.meta.url),
    png,
  );

  await Bun.write(
    new URL("__snapshots__/match_large_values.svg", import.meta.url),
    svg,
  );
  const svgHash = hashSvg(svg);
  expect(svgHash).toMatchSnapshot();
});

test("victory test", async () => {
  const matchVictory = getMatch();
  matchVictory.players.forEach((player) => {
    player.outcome = "Victory";
  });

  const svg = await matchToSvg(matchVictory);
  const png = await svgToPng(svg);
  await Bun.write(
    new URL("__snapshots__/match_victory.png", import.meta.url),
    png,
  );

  await Bun.write(
    new URL("__snapshots__/match_victory.svg", import.meta.url),
    svg,
  );
  const svgHash = hashSvg(svg);
  expect(svgHash).toMatchSnapshot();
});

test("surrender test", async () => {
  const matchSurrender = getMatch();
  matchSurrender.players.forEach((player) => {
    player.outcome = "Surrender";
  });

  const svg = await matchToSvg(matchSurrender);
  const png = await svgToPng(svg);
  await Bun.write(
    new URL("__snapshots__/match_surrender.png", import.meta.url),
    png,
  );

  await Bun.write(
    new URL("__snapshots__/match_surrender.svg", import.meta.url),
    svg,
  );
  const svgHash = hashSvg(svg);
  expect(svgHash).toMatchSnapshot();
});

test("no rank before match test", async () => {
  const matchNoRankBefore = getMatch();
  matchNoRankBefore.players.forEach((player) => {
    player.rankBeforeMatch = undefined;
    player.rankAfterMatch = {
      wins: 50,
      losses: 30,
      tier: "gold",
      division: 3,
      lp: 0,
    };
  });

  const svg = await matchToSvg(matchNoRankBefore);
  const png = await svgToPng(svg);
  await Bun.write(
    new URL("__snapshots__/match_no_rank_before.png", import.meta.url),
    png,
  );

  await Bun.write(
    new URL("__snapshots__/match_no_rank_before.svg", import.meta.url),
    svg,
  );
  const svgHash = hashSvg(svg);
  expect(svgHash).toMatchSnapshot();
});

test("multiple highlighted players test", async () => {
  const match: CompletedMatch = getMatch();
  // Add a second highlighted player
  match.players.push({
    playerConfig: {
      alias: "second player",
      league: {
        leagueAccount: {
          puuid: LeaguePuuidSchema.parse(
            "XtEsV464OFaO3c0_q9REa6wYF0HpC2LK4laLnyM7WhfAVeuDa9biieJ5ZRD049AUCBjLjyBeeezTaw",
          ),
          region: "AMERICA_NORTH",
        },
      },
      discordAccount: {
        id: DiscordAccountIdSchema.parse("98765432109876543"),
      },
    },
    rankBeforeMatch: {
      division: 2,
      tier: "silver",
      lp: 50,
      wins: 20,
      losses: 10,
    },
    rankAfterMatch: {
      division: 1,
      tier: "silver",
      lp: 0,
      wins: 25,
      losses: 12,
    },
    wins: 20,
    losses: 10,
    champion: {
      riotIdGameName: "Mr Spaghetti",
      championName: "Aatrox",
      kills: 5,
      deaths: 2,
      assists: 15,
      items: [1056, 3285, 3020, 3165, 3102, 3089, 3363],
      spells: [4, 7],
      runes: [],
      lane: "middle",
      creepScore: 210,
      visionScore: 25,
      damage: 22_000,
      gold: 13_000,
      level: 17,
    },
    outcome: "Victory",
    team: "blue",
    lane: "middle",
    laneOpponent: {
      riotIdGameName: "enemy mid",
      championName: "Zed",
      kills: 7,
      deaths: 7,
      assists: 7,
      items: [3142, 6692, 3158, 3071, 3814, 6694, 3364],
      spells: [4, 14],
      runes: [],
      lane: "middle",
      creepScore: 185,
      visionScore: 15,
      damage: 18_000,
      gold: 12_000,
      level: 16,
    },
  });

  const svg = await matchToSvg(match);
  const png = await svgToPng(svg);
  await Bun.write(
    new URL(
      "__snapshots__/match_multiple_highlighted_players.png",
      import.meta.url,
    ),
    png,
  );

  await Bun.write(
    new URL(
      "__snapshots__/match_multiple_highlighted_players.svg",
      import.meta.url,
    ),
    svg,
  );
  // Hash the SVG for snapshot comparison instead of storing the full content
  const svgHash = hashSvg(svg);
  expect(svgHash).toMatchSnapshot();
});

test("clash game test", async () => {
  const matchClash = getMatch();
  matchClash.queueType = "clash";

  const svg = await matchToSvg(matchClash);
  const png = await svgToPng(svg);
  await Bun.write(
    new URL("__snapshots__/match_clash.png", import.meta.url),
    png,
  );
  await Bun.write(
    new URL("__snapshots__/match_clash.svg", import.meta.url),
    svg,
  );

  const svgHash = hashSvg(svg);
  expect(svgHash).toMatchSnapshot();
});

test("aram clash game test", async () => {
  const matchAramClash = getMatch();
  matchAramClash.queueType = "aram clash";

  const svg = await matchToSvg(matchAramClash);
  const png = await svgToPng(svg);
  await Bun.write(
    new URL("__snapshots__/match_aram_clash.png", import.meta.url),
    png,
  );
  await Bun.write(
    new URL("__snapshots__/match_aram_clash.svg", import.meta.url),
    svg,
  );

  const svgHash = hashSvg(svg);
  expect(svgHash).toMatchSnapshot();
});

test("multiple players with promotion and demotion test", async () => {
  const match: CompletedMatch = getMatch();

  // First player (top) - PROMOTED from Gold 4 to Gold 3
  match.players[0]!.rankBeforeMatch = {
    division: 4,
    tier: "gold",
    lp: 90,
    wins: 10,
    losses: 20,
  };
  match.players[0]!.rankAfterMatch = {
    division: 3,
    tier: "gold",
    lp: 0,
    wins: 11,
    losses: 20,
  };
  match.players[0]!.outcome = "Victory";

  // Second player (jungle) - DEMOTED from Platinum 4 to Gold 1
  match.players.push({
    playerConfig: {
      alias: "jungler",
      league: {
        leagueAccount: {
          puuid: LeaguePuuidSchema.parse(
            "XtEsV464OFaO3c0_q9REa6wYF0HpC2LK4laLnyM7WhfAVeuDz9biieJ5ZRD049AUCBjLjyBeeezTaw",
          ),
          region: "AMERICA_NORTH",
        },
      },
      discordAccount: {
        id: DiscordAccountIdSchema.parse("98765432109876543"),
      },
    },
    rankBeforeMatch: {
      division: 4,
      tier: "platinum",
      lp: 0,
      wins: 30,
      losses: 35,
    },
    rankAfterMatch: {
      division: 1,
      tier: "gold",
      lp: 75,
      wins: 30,
      losses: 36,
    },
    wins: 30,
    losses: 35,
    champion: { ...match.teams.blue[1]!, runes: [] },
    outcome: "Defeat",
    team: "blue",
    lane: "jungle",
    laneOpponent: { ...match.teams.red[1]!, runes: [] },
  });

  // Third player (mid) - no rank before (first tracked game in this queue)
  match.players.push({
    playerConfig: {
      alias: "midlaner",
      league: {
        leagueAccount: {
          puuid: LeaguePuuidSchema.parse(
            "YtEsV464OFaO3c0_q9REa6wYF0HpC2LK4laLnyM7WhfAVeuDz9biieJ5ZRD049AUCBjLjyBeeezTaw",
          ),
          region: "AMERICA_NORTH",
        },
      },
      discordAccount: {
        id: DiscordAccountIdSchema.parse("11111111111111111"),
      },
    },
    rankBeforeMatch: undefined,
    rankAfterMatch: {
      division: 3,
      tier: "silver",
      lp: 0,
      wins: 5,
      losses: 5,
    },
    wins: 5,
    losses: 5,
    champion: { ...match.teams.blue[2]!, runes: [] },
    outcome: "Victory",
    team: "blue",
    lane: "middle",
    laneOpponent: { ...match.teams.red[2]!, runes: [] },
  });

  const svg = await matchToSvg(match);
  const png = await svgToPng(svg);
  await Bun.write(
    new URL(
      "__snapshots__/match_promotion_demotion_mixed.png",
      import.meta.url,
    ),
    png,
  );
  await Bun.write(
    new URL(
      "__snapshots__/match_promotion_demotion_mixed.svg",
      import.meta.url,
    ),
    svg,
  );

  const svgHash = hashSvg(svg);
  expect(svgHash).toMatchSnapshot();
});

// Custom-lobby sizes. A tournament code carries a teamSize of 1-5, so the
// legacy report has to size its canvas to the roster it actually holds.
//
// These render into artifacts/custom/ rather than __snapshots__/ on purpose:
// __snapshots__ is a visual-contract output root, and adding entries there
// would require regenerating manifest.json. The SVG hash below is the real
// regression pin, and unlike the manifest it runs in CI.
const CUSTOM_LOBBY_SIZES = [
  { blue: 1, red: 1, expectedHeight: 1372 },
  { blue: 3, red: 2, expectedHeight: 2170 },
  { blue: 3, red: 3, expectedHeight: 2436 },
  { blue: 4, red: 4, expectedHeight: 2968 },
] as const;

function customLobby(blue: number, red: number): CompletedMatch {
  const match = getMatch();
  const [subject] = match.players;
  if (subject === undefined) throw new Error("fixture has no players");
  // A custom game has no rank, no LP delta and no ranked record. Dropping them
  // here keeps the fixture faithful — and keeps the rendered artifact honest,
  // since that is what a reviewer looks at.
  const {
    rankBeforeMatch: _before,
    rankAfterMatch: _after,
    wins: _wins,
    losses: _losses,
    ...unranked
  } = subject;

  return {
    ...match,
    queueType: "custom",
    // Only the first player is highlighted, and it is blue[0], so truncating
    // from the end keeps the report's subject intact.
    players: [unranked],
    teams: {
      blue: match.teams.blue.slice(0, blue),
      red: match.teams.red.slice(0, red),
    },
  };
}

test("a full 5v5 keeps the exact 3500px canvas", () => {
  // The byte-identity guard for every committed baseline: deriving the height
  // from the roster must reproduce the old constant at ten players. If the
  // report's row spacing ever changes, this fails rather than silently
  // rewriting 24 artifacts.
  expect(standardReportHeight(getMatch())).toBe(3500);
});

for (const { blue, red, expectedHeight } of CUSTOM_LOBBY_SIZES) {
  const label = `${blue.toString()}v${red.toString()}`;

  test(`custom ${label} renders on a ${expectedHeight.toString()}px canvas`, async () => {
    const match = customLobby(blue, red);
    expect(standardReportHeight(match)).toBe(expectedHeight);

    const svg = await matchToSvg(match);
    const png = await svgToPng(svg);
    await Bun.write(
      new URL(
        `../../artifacts/custom/match_custom_${label}.png`,
        import.meta.url,
      ),
      png,
    );

    expect(hashSvg(svg)).toMatchSnapshot();
  }, 30_000);
}
