import { describe, expect, test } from "vitest";
import { LeaguePuuidSchema, disambiguateAlias } from "@scout-for-lol/data";
import {
  collectTakenAliases,
  mergeSuggestions,
  type GraphSuggestion,
} from "#src/components/onboarding/onboarding-auto-graph-helpers.ts";

function puuid(label: string) {
  return LeaguePuuidSchema.parse(label.padEnd(78, "0"));
}

const ALEX_NA = puuid("alex-na");
const ALEX_EUW = puuid("alex-euw");
const CHARLIE = puuid("charlie");
const DUO_ONLY = puuid("duo-only");

function makeSuggestion(
  overrides: Partial<GraphSuggestion> & {
    puuid: ReturnType<typeof puuid>;
    gameName: string;
    tagLine: string;
  },
): GraphSuggestion {
  return {
    riotId: `${overrides.gameName}#${overrides.tagLine}`,
    suggestedAlias: overrides.gameName,
    region: "AMERICA_NORTH",
    gamesTogether: 2,
    sharedWithCount: 1,
    sharedWithAliases: ["Alice"],
    lastPlayedMs: 1_700_000_000_000,
    ...overrides,
  };
}

describe("onboarding auto-graph alias disambiguation", () => {
  test("collectTakenAliases excludes only the matching PUUID and resolves collision-safe aliases", () => {
    const taken = collectTakenAliases(
      [
        {
          alias: "Alex",
          accounts: [{ puuid: ALEX_NA, region: "AMERICA_NORTH" }],
        },
      ],
      [{ puuid: CHARLIE, region: "EU_WEST", alias: "Alex#EUW" }],
    );

    expect(
      disambiguateAlias({
        preferredAlias: "Alex",
        gameName: "Alex",
        tagLine: "NA1",
        region: "AMERICA_NORTH",
        takenAliases: taken,
      }),
    ).toBe("Alex#NA1");

    expect(
      disambiguateAlias({
        preferredAlias: "Alex",
        gameName: "Alex",
        tagLine: "EUW",
        region: "EU_WEST",
        takenAliases: taken,
      }),
    ).toBe("Alex#EUW (EUW)");

    const takenForSelf = collectTakenAliases(
      [
        {
          alias: "Alex",
          accounts: [{ puuid: ALEX_NA, region: "AMERICA_NORTH" }],
        },
      ],
      [],
      ALEX_NA,
    );
    expect(takenForSelf.has("Alex")).toBe(false);
  });

  test("mergeSuggestions disambiguates colliding gameNames across hops and deduplicates matchedMatchIds", () => {
    const hop1: GraphSuggestion[] = [
      makeSuggestion({
        puuid: CHARLIE,
        gameName: "Charlie",
        tagLine: "NA1",
        gamesTogether: 2,
        sharedWithCount: 1,
        sharedWithAliases: ["Alice"],
        matchedMatchIds: ["NA1_1", "NA1_2"],
        lastPlayedMs: 1000,
      }),
      makeSuggestion({
        puuid: DUO_ONLY,
        gameName: "DuoOnly",
        tagLine: "NA1",
        gamesTogether: 2,
        sharedWithCount: 1,
        sharedWithAliases: ["Alice"],
        matchedMatchIds: ["NA1_3", "NA1_4"],
        lastPlayedMs: 9000,
      }),
      makeSuggestion({
        puuid: ALEX_NA,
        gameName: "Alex",
        tagLine: "NA1",
        gamesTogether: 1,
        sharedWithAliases: ["Alice"],
        matchedMatchIds: ["NA1_5"],
      }),
    ];

    const hop2: GraphSuggestion[] = [
      makeSuggestion({
        puuid: CHARLIE,
        gameName: "Charlie",
        tagLine: "NA1",
        gamesTogether: 2,
        sharedWithCount: 1,
        sharedWithAliases: ["Bob"],
        matchedMatchIds: ["NA1_1", "NA1_2"],
        lastPlayedMs: 2000,
      }),
      makeSuggestion({
        puuid: ALEX_EUW,
        gameName: "Alex",
        tagLine: "EUW",
        region: "EU_WEST",
        gamesTogether: 1,
        sharedWithAliases: ["Bob"],
        matchedMatchIds: ["EUW1_6"],
      }),
    ];

    const merged = mergeSuggestions(hop1, hop2, new Set<string>());

    expect(merged[0]).toMatchObject({
      puuid: CHARLIE,
      gamesTogether: 2,
      sharedWithCount: 2,
      sharedWithAliases: ["Alice", "Bob"],
    });
    expect(merged[1]?.puuid).toBe(DUO_ONLY);

    const alexAliases = new Map(
      merged
        .filter((item) => item.gameName === "Alex")
        .map((item) => [item.puuid, item.suggestedAlias]),
    );
    expect(alexAliases.get(ALEX_NA)).toBe("Alex#NA1");
    expect(alexAliases.get(ALEX_EUW)).toBe("Alex#EUW");
  });
});
