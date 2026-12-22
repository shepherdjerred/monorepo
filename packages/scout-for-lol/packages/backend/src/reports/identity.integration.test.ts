import type { LeaguePuuid } from "@scout-for-lol/domain/identity/league-account.ts";
import { afterAll, beforeEach, describe, expect, test } from "vitest";
import { createTestDatabase } from "#src/testing/test-database.ts";
import { testGuildId, testPuuid } from "#src/testing/test-ids.ts";
import { resolveLakeDir } from "#src/report-lake/paths.ts";
import {
  resetTestLake,
  writeTestLake,
} from "#src/testing/report-lake/test-report-lake.ts";
import type { TestLakeMatchFact } from "#src/testing/report-lake/rows.ts";
import { executeReportQuery } from "#src/reports/query/query-engine.ts";
import { GLOBAL_SCOPE, guildScope } from "#src/reports/duckdb/scope.ts";
import { resolvePlayerIdentities } from "#src/reports/identity.ts";
import {
  foldPlayerQuery,
  fuzzyMatchGuildPeople,
  levenshteinDistance,
} from "#src/reports/identity-fuzzy.ts";
import {
  RiotMatchIdSchema,
  type RiotMatchId,
} from "@scout-for-lol/domain/identity/brands.ts";
import { formatScoutQl } from "@scout-for-lol/data/model/scoutql/editor/format.ts";

/**
 * Identity: one person, several accounts, several names.
 *
 * The fixture reproduces the two fan-outs that compound in production. "Aaron"
 * is one tracked player with two accounts and several historical Riot IDs.
 * "Edward" is a second player
 * whose old Riot ID happens to begin with another player's alias — the shape
 * that let one person's stats surface under another person's name.
 */

const { prisma } = createTestDatabase("report-identity-test");
const serverId = testGuildId("515151");
const otherServerId = testGuildId("626262");
const now = new Date(Date.UTC(2026, 4, 17, 12, 0, 0));
const lakeDir = resolveLakeDir();

const AARON_MAIN = testPuuid("aaron-main");
const AARON_SMURF = testPuuid("aaron-smurf");
const EDWARD = testPuuid("edward-main");
const OTHER_PLAYER = testPuuid("other-player");

function fact(
  overrides: Partial<TestLakeMatchFact> & {
    matchId: RiotMatchId;
    puuid: LeaguePuuid;
    playerId: number;
    playerAlias: string;
  },
): TestLakeMatchFact {
  return {
    queue: "solo",
    win: true,
    surrendered: false,
    kills: 5,
    deaths: 3,
    assists: 7,
    gameCreationAt: new Date(Date.UTC(2026, 4, 1, 0, 0, 0)),
    ...overrides,
  };
}

const matchFacts: TestLakeMatchFact[] = [
  // Aaron's main, renamed part-way through: two Riot IDs, one PUUID.
  fact({
    matchId: RiotMatchIdSchema.parse("NA1_9100000000"),
    puuid: AARON_MAIN,
    playerId: 1,
    playerAlias: "Aaron",
    accountAlias: "Old Aaron",
    riotIdGameName: "DarkinBunnygirl",
    gameCreationAt: new Date(Date.UTC(2026, 3, 1)),
  }),
  fact({
    matchId: RiotMatchIdSchema.parse("NA1_9100000010"),
    puuid: AARON_MAIN,
    playerId: 1,
    playerAlias: "Aaron",
    accountAlias: "Old Aaron",
    riotIdGameName: "GexIsAngry",
    gameCreationAt: new Date(Date.UTC(2026, 4, 1)),
  }),
  // Aaron's second account: a third Riot ID, a second PUUID.
  fact({
    matchId: RiotMatchIdSchema.parse("NA1_9100000020"),
    puuid: AARON_SMURF,
    playerId: 1,
    playerAlias: "Aaron",
    accountAlias: "Old Aaron",
    riotIdGameName: "EddieChavez",
    gameCreationAt: new Date(Date.UTC(2026, 4, 2)),
  }),
  // The same bare game name can match two accounts owned by one person. The
  // resolver must expand the first match, claim both PUUIDs, and not return a
  // duplicate identity for the second.
  fact({
    matchId: RiotMatchIdSchema.parse("NA1_9100000030"),
    puuid: AARON_MAIN,
    playerId: 1,
    playerAlias: "Aaron",
    accountAlias: "Old Aaron",
    riotIdGameName: "SharedName",
    riotIdTagline: "ONE",
    gameCreationAt: new Date(Date.UTC(2026, 2, 1)),
  }),
  fact({
    matchId: RiotMatchIdSchema.parse("NA1_9100000040"),
    puuid: AARON_SMURF,
    playerId: 1,
    playerAlias: "Aaron",
    accountAlias: "Old Aaron",
    riotIdGameName: "SharedName",
    riotIdTagline: "TWO",
    gameCreationAt: new Date(Date.UTC(2026, 2, 2)),
  }),
  // Edward, whose old name starts with the word "Long".
  fact({
    matchId: RiotMatchIdSchema.parse("NA1_9100000050"),
    puuid: EDWARD,
    playerId: 2,
    playerAlias: "Edward",
    riotIdGameName: "Long Tentacles",
    gameCreationAt: new Date(Date.UTC(2026, 4, 3)),
  }),
  // Player ids are allocated independently per server. This unrelated player
  // deliberately collides with Aaron's id and must not join to him when the
  // asker belongs to both servers.
  fact({
    matchId: RiotMatchIdSchema.parse("NA1_9100000060"),
    puuid: OTHER_PLAYER,
    playerId: 1,
    playerAlias: "Other",
    accountServerIds: [otherServerId],
    riotIdGameName: "NotAaron",
    gameCreationAt: new Date(Date.UTC(2026, 4, 4)),
  }),
];

beforeEach(async () => {
  await resetTestLake(lakeDir);
  await writeTestLake(lakeDir, { serverId, matchFacts });
});

afterAll(async () => {
  await prisma.$disconnect();
});

describe("player identity resolution", () => {
  test("cancels identity reads when the caller stops", async () => {
    const controller = new AbortController();
    controller.abort();

    await expect(
      resolvePlayerIdentities({
        query: "Aaron",
        guildIds: [serverId],
        lakeDir,
        abortSignal: controller.signal,
      }),
    ).rejects.toMatchObject({ name: "AbortError" });
  });

  test("an alias resolves to every account and every past name", async () => {
    const aaron = await expectResolvesToAaron("Aaron");
    expect(aaron?.riotIds.toSorted()).toEqual([
      "DarkinBunnygirl#NA1",
      "EddieChavez#NA1",
      "GexIsAngry#NA1",
      "SharedName#ONE",
      "SharedName#TWO",
    ]);
    expect(aaron?.riotIds[0]).toBe("EddieChavez#NA1");
    expect(aaron?.lastSeen).toContain("2026-05-02");
  });

  test("an account alias expands to every account owned by the player", async () => {
    await expectResolvesToAaron("Old Aaron");
  });

  test("two matching accounts owned by one player resolve once", async () => {
    const found = await resolvePlayerIdentities({
      query: "SharedName",
      guildIds: [serverId],
      lakeDir,
    });

    expect(found).toHaveLength(1);
    expect(found[0]?.displayName).toBe("Aaron");
    expect(found[0]?.games).toBe(5);
  });

  test("same numeric player id on another server stays a different person", async () => {
    const found = await resolvePlayerIdentities({
      query: "Aaron",
      guildIds: [serverId, otherServerId],
      lakeDir,
    });

    expect(found).toHaveLength(1);
    expect(found[0]?.puuids).not.toContain(OTHER_PLAYER);
    expect(found[0]?.games).toBe(5);
  });

  test("the same unlinked PUUID tracked by two servers resolves once", async () => {
    await resetTestLake(lakeDir);
    await writeTestLake(lakeDir, {
      serverId,
      alsoTrackedBy: [otherServerId],
      matchFacts: matchFacts.filter((row) => row.puuid !== OTHER_PLAYER),
    });

    const found = await resolvePlayerIdentities({
      query: "Aaron",
      guildIds: [serverId, otherServerId],
      lakeDir,
    });

    expect(found).toHaveLength(1);
    expect(found[0]?.games).toBe(5);
  });

  // The bug in one assertion: one of Aaron's names must answer for Aaron, not
  // for the slice of games played under that name.
  test("a Riot ID belonging to a tracked account resolves to the person", async () => {
    const found = await resolvePlayerIdentities({
      query: "GexIsAngry#NA1",
      guildIds: [serverId],
      lakeDir,
    });

    expect(found).toHaveLength(1);
    expect(found[0]?.displayName).toBe("Aaron");
    expect(found[0]?.games).toBe(5);
  });

  // "Long" is nobody here. Matching it to Edward's "Long Tentacles" would
  // report one player's games under another player's name — which reads as a
  // perfectly ordinary answer, unlike an under-count.
  test("a name is not matched to a different player's Riot ID", async () => {
    expect(
      await resolvePlayerIdentities({
        query: "Long",
        guildIds: [serverId],
        lakeDir,
      }),
    ).toEqual([]);

    const edward = await resolvePlayerIdentities({
      query: "Long Tentacles",
      guildIds: [serverId],
      lakeDir,
    });
    expect(edward[0]?.displayName).toBe("Edward");
  });

  // The alias lookup is the one part that crosses into per-server data, so it
  // must answer only for servers the asker actually belongs to.
  test("an alias is invisible to someone outside that server", async () => {
    expect(
      await resolvePlayerIdentities({
        query: "Aaron",
        guildIds: [otherServerId],
        lakeDir,
      }),
    ).toEqual([]);
  });
});

/** Total `games` across every returned row, for a global-scope query. */
async function games(queryText: string): Promise<number> {
  const result = await executeReportQuery({
    prisma,
    scope: GLOBAL_SCOPE,
    askerGuildIds: [serverId],
    queryText,
    now,
  });
  return result.rows.reduce(
    (total, row) => total + Number(row.values[0]?.value ?? 0),
    0,
  );
}

describe("typeahead prefix matching", () => {
  test("a prefix finds the player an exact match cannot", async () => {
    // The composer's `@` picker searches while the reader is still typing, so
    // exact matching returned nothing until they had typed a complete alias —
    // which defeats the point of a picker.
    const exact = await resolvePlayerIdentities({
      query: "Aar",
      guildIds: [serverId],
      lakeDir,
    });
    expect(exact).toEqual([]);

    const prefix = await resolvePlayerIdentities({
      query: "Aar",
      guildIds: [serverId],
      lakeDir,
      match: "prefix",
    });
    expect(prefix).toHaveLength(1);
    expect(prefix[0]?.displayName).toBe("Aaron");
  });

  test("a wildcard typed by the reader is a literal character", async () => {
    // `%` and `_` mean something to LIKE and nothing to the person typing, so
    // an unescaped `%` would return every tracked player in the server.
    const found = await resolvePlayerIdentities({
      query: "%",
      guildIds: [serverId],
      lakeDir,
      match: "prefix",
    });
    expect(found).toEqual([]);
  });

  test("exact stays exact, so player() cannot widen by accident", async () => {
    // `player('…')` refuses an ambiguous name, and a prefix rule leaking into
    // it would turn "one person" into "ambiguous" for perfectly good queries.
    const found = await resolvePlayerIdentities({
      query: "Aar",
      guildIds: [serverId],
      lakeDir,
    });
    expect(found).toEqual([]);
  });
});

describe("PUUIDs stay in the data layer", () => {
  // The owner's constraint, as a test. Stored query text is rendered in the
  // transcript, served unauthenticated to anyone holding a share link, baked
  // into markdown exports, and replayed into the model's context on every
  // follow-up — so a PUUID reaching it escapes in four directions at once.
  // `player('…')` keeps the human name in the text and resolves behind it.
  test("a resolved query still reads as the name the author wrote", async () => {
    const queryText =
      "SELECT COUNT(*) AS games FROM match_participants WHERE player = player('Aaron') GROUP BY player";

    const result = await executeReportQuery({
      prisma,
      scope: GLOBAL_SCOPE,
      askerGuildIds: [serverId],
      queryText,
      now,
    });

    const formatted = formatScoutQl(queryText);
    expect(formatted).toContain("player = player('Aaron')");
    for (const puuid of [AARON_MAIN, AARON_SMURF, EDWARD]) {
      expect(formatted).not.toContain(puuid);
      expect(JSON.stringify(result.plan)).not.toContain(puuid);
    }
  });

  // The label a reader sees is the most recent Riot ID, not an arbitrary one:
  // grouping is by puuid, so `any_value` could surface a name the player has
  // not used in months, and two runs could disagree.
  test("a renamed player is labelled with their current Riot ID", async () => {
    const result = await executeReportQuery({
      prisma,
      scope: GLOBAL_SCOPE,
      askerGuildIds: [serverId],
      queryText:
        "SELECT COUNT(*) AS games FROM match_participants WHERE player = player('Aaron') GROUP BY player",
      now,
    });

    const labels = result.rows.map((row) => row.label).toSorted();
    // AARON_MAIN's latest game is under GexIsAngry, not the older
    // DarkinBunnygirl; AARON_SMURF has only ever been EddieChavez.
    expect(labels).toEqual(["EddieChavez#NA1", "GexIsAngry#NA1"]);
  });
});

describe("player('…') in a query", () => {
  test("counts every account and every past name", async () => {
    expect(
      await games(
        "SELECT COUNT(*) AS games FROM match_participants WHERE player = player('Aaron') GROUP BY player",
      ),
    ).toBe(5);
  });

  test("a bare Riot ID still finds only that name's games", async () => {
    expect(
      await games(
        "SELECT COUNT(*) AS games FROM match_participants WHERE player = 'GexIsAngry#NA1' GROUP BY player",
      ),
    ).toBe(1);
  });

  // An unresolvable reference must not compile to "no filter" or to an empty
  // IN (): both answer a question nobody asked and look like a real result.
  test("an unresolvable name fails instead of matching everyone", async () => {
    await expect(
      games(
        "SELECT COUNT(*) AS games FROM match_participants WHERE player = player('nobody') GROUP BY player",
      ),
    ).rejects.toThrow('No player matches "nobody"');
  });
});

// Guild scope joins `accounts a`, which also carries a puuid column, so an
// unqualified predicate is ambiguous and the query fails to compile. Nothing
// exercised player('…') outside global scope until this test.
test("player('…') also works in guild scope", async () => {
  const result = await executeReportQuery({
    prisma,
    scope: guildScope(serverId),
    queryText:
      "SELECT COUNT(*) AS games FROM match_participants WHERE player = player('Aaron') GROUP BY player",
    now,
  });

  const total = result.rows.reduce(
    (sum, row) => sum + Number(row.values[0]?.value ?? 0),
    0,
  );
  expect(total).toBe(5);
});

async function expectResolvesToAaron(query: string) {
  const found = await resolvePlayerIdentities({
    query,
    guildIds: [serverId],
    lakeDir,
  });
  expect(found).toHaveLength(1);
  expect(found[0]?.displayName).toBe("Aaron");
  expect(found[0]?.puuids.toSorted()).toEqual(
    [AARON_MAIN, AARON_SMURF].toSorted(),
  );
  expect(found[0]?.games).toBe(5);
  return found[0];
}

describe("fuzzy & multi-name guild player resolution", () => {
  test("foldPlayerQuery strips diacritics and normalizes case/whitespace", () => {
    expect(foldPlayerQuery("  Fílipe   Thé  Màgo ")).toBe("filipe the mago");
    expect(levenshteinDistance("filipethemago", "filipethemgo")).toBe(1);
  });

  test("fuzzyMatchGuildPeople handles accents, spaceless typos, substrings, and space-separated mentions", () => {
    const people = [
      {
        key: "1:Fílipe The Mago",
        trackedAlias: "Fílipe The Mago",
        puuids: ["puuid-1"],
        names: ["Fílipe The Mago", "MagoDoMid"],
      },
      {
        key: "2:Ertu",
        trackedAlias: "Ertu",
        puuids: ["puuid-2"],
        names: ["Ertu"],
      },
      {
        key: "3:Sabri",
        trackedAlias: "Sabri",
        puuids: ["puuid-3"],
        names: ["Sabri"],
      },
    ];

    // Diacritic + spaceless exact match
    expect(
      fuzzyMatchGuildPeople("filipethemago", people).matches.map(
        (p) => p.trackedAlias,
      ),
    ).toEqual(["Fílipe The Mago"]);

    // Typo tolerance via Levenshtein
    expect(
      fuzzyMatchGuildPeople("filipethemgo", people).matches.map(
        (p) => p.trackedAlias,
      ),
    ).toEqual(["Fílipe The Mago"]);

    // Substring match
    expect(
      fuzzyMatchGuildPeople("filipe", people).matches.map(
        (p) => p.trackedAlias,
      ),
    ).toEqual(["Fílipe The Mago"]);

    // Space-separated multi-name mention ("ertu sabri")
    const multi = fuzzyMatchGuildPeople("ertu sabri", people);
    expect(multi.multiName).toBe(true);
    expect(multi.matches.map((p) => p.trackedAlias)).toEqual(["Ertu", "Sabri"]);
  });

  test("resolvePlayerIdentities resolves accented, typo, and multi-name queries against tracked guild players", async () => {
    const filipePuuid = testPuuid("filipe-mago");
    const ertuPuuid = testPuuid("ertu-player");
    const sabriPuuid = testPuuid("sabri-player");
    await writeTestLake(lakeDir, {
      serverId,
      matchFacts: [
        fact({
          matchId: RiotMatchIdSchema.parse("NA1_9200000001"),
          puuid: filipePuuid,
          playerId: 10,
          playerAlias: "Fílipe The Mago",
          riotIdGameName: "FílipeTheMago",
        }),
        fact({
          matchId: RiotMatchIdSchema.parse("NA1_9200000002"),
          puuid: ertuPuuid,
          playerId: 11,
          playerAlias: "Ertu",
          riotIdGameName: "ErtuTR",
        }),
        fact({
          matchId: RiotMatchIdSchema.parse("NA1_9200000003"),
          puuid: sabriPuuid,
          playerId: 12,
          playerAlias: "Sabri",
          riotIdGameName: "SabriTR",
        }),
      ],
    });

    const accent = await resolvePlayerIdentities({
      query: "filipethemago",
      guildIds: [serverId],
      match: "fuzzy",
      lakeDir,
    });
    expect(accent).toHaveLength(1);
    expect(accent[0]?.displayName).toBe("Fílipe The Mago");

    const typo = await resolvePlayerIdentities({
      query: "filipethemgo",
      guildIds: [serverId],
      match: "fuzzy",
      lakeDir,
    });
    expect(typo).toHaveLength(1);
    expect(typo[0]?.displayName).toBe("Fílipe The Mago");

    const multi = await resolvePlayerIdentities({
      query: "ertu sabri",
      guildIds: [serverId],
      match: "fuzzy",
      lakeDir,
    });
    expect(multi).toHaveLength(2);
    expect(multi.map((identity) => identity.displayName).toSorted()).toEqual([
      "Ertu",
      "Sabri",
    ]);
    expect(multi.every((identity) => identity.multiNameMatch === true)).toBe(
      true,
    );
  });
});
