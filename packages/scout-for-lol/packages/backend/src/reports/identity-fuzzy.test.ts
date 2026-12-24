import { describe, expect, test } from "vitest";
import { z } from "zod";
import {
  LeaguePuuidSchema,
  type LeaguePuuid,
} from "@scout-for-lol/domain/identity/league-account.ts";
import {
  foldPlayerQuery,
  fuzzyMatchGuildPeople,
  levenshteinDistance,
  lookupGuildFuzzyCandidates,
  type FuzzyAccountRow,
  type FuzzyGuildPerson,
} from "#src/reports/identity-fuzzy.ts";
import { testGuildId, testPuuid } from "#src/testing/test-ids.ts";

function person(alias: string, ...names: string[]): FuzzyGuildPerson {
  return {
    key: alias,
    trackedAlias: alias,
    puuids: [alias],
    names: [alias, ...names],
  };
}

const FILIPE = person("Fílipe The Mago", "MagoGG");
const ERTU = person("Ertu", "ErtuTR");
const SABRI = person("Sabri", "SabriTR");
const PEOPLE = [FILIPE, ERTU, SABRI];

function matched(query: string, people: readonly FuzzyGuildPerson[] = PEOPLE) {
  const result = fuzzyMatchGuildPeople(query, people);
  return {
    aliases: result.matches.map((entry) => entry.trackedAlias),
    multiName: result.multiName,
  };
}

describe("foldPlayerQuery", () => {
  test("ignores accents, case and repeated whitespace", () => {
    expect(foldPlayerQuery("  Fílipe\t THE   Mágo ")).toBe("filipe the mago");
  });
});

describe("levenshteinDistance", () => {
  test.each([
    ["ertu", "ertu", 0],
    ["", "abc", 3],
    ["abc", "", 3],
    ["kitten", "sitting", 3],
    ["ertu", "etru", 2],
  ])("%s to %s is %i edits", (left, right, distance) => {
    expect(levenshteinDistance(left, right)).toBe(distance);
  });
});

describe("fuzzyMatchGuildPeople", () => {
  test("matches a name without its accents or spaces", () => {
    expect(matched("filipethemago").aliases).toEqual(["Fílipe The Mago"]);
  });

  test("matches any tracked name, not only the alias", () => {
    expect(matched("magogg").aliases).toEqual(["Fílipe The Mago"]);
  });

  test.each(["ertu sabri", "ertu, sabri", "ertu and sabri", "ertu vs sabri"])(
    "reads %j as two people",
    (query) => {
      expect(matched(query)).toEqual({
        aliases: ["Ertu", "Sabri"],
        multiName: true,
      });
    },
  );

  test("does not report two people when one of the names is unknown", () => {
    expect(matched("ertu nobody").multiName).toBe(false);
  });

  test("does not report two people when both names mean the same person", () => {
    expect(matched("ertu ertutr")).toEqual({
      aliases: ["Ertu"],
      multiName: false,
    });
  });

  test("keeps every person a partial name could mean", () => {
    const twins = [person("Sam Jones"), person("Sam Smith"), ERTU];
    expect(matched("sam", twins).aliases).toEqual(["Sam Jones", "Sam Smith"]);
  });

  test("matches all words of a name regardless of their order", () => {
    expect(matched("mago filipe").aliases).toEqual(["Fílipe The Mago"]);
  });

  test("finds a tracked name inside a longer query", () => {
    expect(matched("sabrina").aliases).toEqual(["Sabri"]);
  });

  test("forgives a typo and prefers the closest person", () => {
    const close = [person("Jonathan"), person("Jonatham99")];
    expect(matched("jonathn", close).aliases).toEqual(["Jonathan"]);
  });

  test("returns every person tied at the closest distance", () => {
    const tied = [person("Marka"), person("Markb"), ERTU];
    expect(matched("markc", tied).aliases).toEqual(["Marka", "Markb"]);
  });

  test("refuses names that are too different or too short to guess", () => {
    expect(matched("zzzzzz").aliases).toEqual([]);
    expect(matched("sb").aliases).toEqual([]);
  });

  test("returns nothing for a blank query or an empty server", () => {
    expect(matched("   ")).toEqual({ aliases: [], multiName: false });
    expect(matched("ertu", [])).toEqual({ aliases: [], multiName: false });
  });
});

const GUILD = testGuildId("990001");

function account(
  playerId: number,
  alias: string,
  puuid: string,
  accountAlias: string | null = null,
): FuzzyAccountRow {
  return {
    server_id: GUILD,
    puuid: LeaguePuuidSchema.parse(testPuuid(puuid)),
    player_id: playerId,
    player_alias: alias,
    account_alias: accountAlias,
    discord_id: null,
  };
}

const ACCOUNTS = [
  account(1, "Ertu", "ertu-main"),
  account(1, "Ertu", "ertu-smurf", "Tiny Turk"),
  account(2, "Sabri", "sabri-main"),
];

/** A lake holding the given accounts and past in-game names. */
function lookup(input: {
  query: string;
  accounts?: FuzzyAccountRow[];
  gameNames?: { puuid: LeaguePuuid; riot_id_game_name: string }[];
  accountsParquet?: string | undefined;
  guildIds?: (typeof GUILD)[];
}) {
  const queries: string[] = [];
  const candidates = lookupGuildFuzzyCandidates({
    query: input.query,
    accountsParquet:
      "accountsParquet" in input ? input.accountsParquet : "accounts.parquet",
    guildIds: input.guildIds ?? [GUILD],
    source: { sql: "SELECT * FROM matches", params: [] },
    accountSchema: z.custom<FuzzyAccountRow>(),
    groupByPerson: (rows) => [
      ...Map.groupBy(rows, (row) => row.player_id).values(),
    ],
    runQuery: (sql, _params, schema) => {
      queries.push(sql);
      const rows = sql.includes("read_parquet")
        ? (input.accounts ?? ACCOUNTS)
        : (input.gameNames ?? []);
      return Promise.resolve(z.array(schema).parse(rows));
    },
  });
  return { candidates, queries };
}

describe("lookupGuildFuzzyCandidates", () => {
  test("returns every account of the matched person", async () => {
    await expect(lookup({ query: "ertu" }).candidates).resolves.toEqual([
      {
        puuids: [testPuuid("ertu-main"), testPuuid("ertu-smurf")],
        matchedBy: "alias",
        trackedAlias: "Ertu",
      },
    ]);
  });

  test("matches an account alias and a past in-game name", async () => {
    const byAccountAlias = await lookup({ query: "tinyturk" }).candidates;
    expect(byAccountAlias.map((entry) => entry.trackedAlias)).toEqual(["Ertu"]);

    const byGameName = await lookup({
      query: "OldNickname",
      gameNames: [
        {
          puuid: LeaguePuuidSchema.parse(testPuuid("sabri-main")),
          riot_id_game_name: "OldNickname",
        },
      ],
    }).candidates;
    expect(byGameName.map((entry) => entry.trackedAlias)).toEqual(["Sabri"]);
  });

  test("flags candidates that came from a multi-name query", async () => {
    const candidates = await lookup({ query: "ertu sabri" }).candidates;
    expect(
      candidates.map((entry) => [entry.trackedAlias, entry.multiNameMatch]),
    ).toEqual([
      ["Ertu", true],
      ["Sabri", true],
    ]);
  });

  test("queries nothing without an accounts file or a server", async () => {
    const noFile = lookup({ query: "ertu", accountsParquet: undefined });
    await expect(noFile.candidates).resolves.toEqual([]);
    const noGuild = lookup({ query: "ertu", guildIds: [] });
    await expect(noGuild.candidates).resolves.toEqual([]);
    expect([...noFile.queries, ...noGuild.queries]).toEqual([]);
  });

  test("does not scan match history for a server with no accounts", async () => {
    const empty = lookup({ query: "ertu", accounts: [] });
    await expect(empty.candidates).resolves.toEqual([]);
    expect(empty.queries).toHaveLength(1);
  });
});
