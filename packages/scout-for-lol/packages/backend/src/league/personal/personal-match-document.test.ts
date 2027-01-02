import { describe, expect, test } from "vitest";
import {
  RawMatchSchema,
  RiotMatchIdSchema,
  type RawMatch,
} from "@scout-for-lol/data";
import { z } from "zod";
import { puuidHash } from "#src/league/crawl/crawl-config.ts";
import { flattenMatch } from "#src/report-lake/flatten.ts";
import {
  personalTestMatch,
  personalTestName,
  personalTestPlayer,
} from "#src/testing/personal/personal-fixtures.ts";
import {
  cleanPersonalMatch,
  decodePersonalMatch,
  encodePersonalMatch,
  parsePersonalRiotMatch,
  participantHashesOf,
} from "./personal-match-document.ts";

const GAME = RiotMatchIdSchema.parse("EUW1_7100000001");
const CY = 3;
const DEE = 7;
/** The fixture is an Arena game. */
const PLAYERS = 16;

function erased(...seats: number[]): Set<string> {
  return new Set(seats.map((seat) => puuidHash(personalTestPlayer(seat))));
}

/** The stored file's text, as anyone with the file would read it. */
function stored(match: RawMatch): string {
  return new TextDecoder().decode(
    Bun.zstdDecompressSync(encodePersonalMatch(match)),
  );
}

const AnyRowSchema = z.looseObject({
  challenges: z.looseObject({}),
  perks: z.looseObject({}),
  missions: z.looseObject({}),
});
const LooseMatchSchema = z.looseObject({
  info: z.looseObject({
    teams: z.array(z.looseObject({})),
    participants: z.array(AnyRowSchema),
  }),
});
type LooseMatch = z.infer<typeof LooseMatchSchema>;

function seatOf(raw: LooseMatch, seat: number) {
  const row = raw.info.participants[seat];
  if (row === undefined) throw new Error("No such seat");
  return row;
}

describe("a saved game without an erased player", () => {
  test("names them nowhere in the file, and everyone else as before", async () => {
    const match = await personalTestMatch();
    const text = stored(cleanPersonalMatch(match, erased(CY, DEE)));

    for (const seat of match.info.participants.keys()) {
      const gone = seat === CY || seat === DEE;
      expect(text.includes(personalTestPlayer(seat))).toBe(!gone);
      expect(text.includes(personalTestName(seat))).toBe(!gone);
    }
  });

  test("keeps their champion and result", async () => {
    const match = await personalTestMatch();
    const before = match.info.participants[CY];
    const after = cleanPersonalMatch(match, erased(CY)).info.participants[CY];

    expect(after).toMatchObject({
      puuid: null,
      participantKind: "unresolved",
      riotIdTagline: "",
      championId: before?.championId,
      kills: before?.kills,
      win: before?.win,
    });
  });

  /** Each puts `value` somewhere Riot sends nothing today. */
  const PLACES: [string, (raw: LooseMatch, value: string) => void][] = [
    ["the document", (raw, value) => (raw["later"] = value)],
    ["the game", (raw, value) => (raw.info["later"] = value)],
    ["a team", (raw, value) => (raw.info.teams[0]!["later"] = value)],
    ["their row", (raw, value) => (seatOf(raw, CY)["later"] = value)],
    ["another row", (raw, value) => (seatOf(raw, 0)["later"] = value)],
    [
      "their challenges",
      (raw, value) => (seatOf(raw, CY).challenges["later"] = value),
    ],
    ["their perks", (raw, value) => (seatOf(raw, CY).perks["later"] = value)],
    [
      "their missions",
      (raw, value) => (seatOf(raw, CY).missions["later"] = value),
    ],
  ];

  test.each(PLACES)(
    "drops a name from a new field in %s",
    async (_place, put) => {
      const raw = LooseMatchSchema.parse(
        structuredClone(await personalTestMatch()),
      );
      put(raw, `new ${personalTestName(CY)}`);
      const match = RawMatchSchema.parse(raw);
      expect(stored(match)).toContain(`new ${personalTestName(CY)}`);
      expect(stored(cleanPersonalMatch(match, erased(CY)))).not.toContain(
        personalTestName(CY),
      );
    },
  );

  test("drops the lobby's name", async () => {
    const match = await personalTestMatch();
    const named = {
      ...match,
      info: { ...match.info, gameName: `${personalTestName(CY)}'s game` },
    };
    expect(stored(cleanPersonalMatch(named, erased(CY)))).not.toContain(
      personalTestName(CY),
    );
  });

  test.each([
    ["PUUID", personalTestPlayer(CY)],
    ["summoner ID", `summoner-${personalTestName(CY)}`],
  ])("is refused when their %s is in another field", async (_name, id) => {
    const match = await personalTestMatch();
    const named = {
      ...match,
      info: { ...match.info, tournamentCode: `for-${id}` },
    };
    expect(() => cleanPersonalMatch(named, erased(CY))).toThrow(
      "still names an erased player",
    );
  });

  test("is unchanged when nobody in it was erased", async () => {
    const match = await personalTestMatch();
    expect(cleanPersonalMatch(match, new Set(["f".repeat(64)]))).toBe(match);
  });

  test("can be cleaned again from its file", async () => {
    const once = cleanPersonalMatch(await personalTestMatch(), erased(CY));
    const twice = cleanPersonalMatch(
      decodePersonalMatch(encodePersonalMatch(once)),
      erased(CY, DEE),
    );
    expect(stored(twice)).not.toContain(personalTestName(DEE));
    expect(participantHashesOf(twice)).toHaveLength(PLAYERS - 2);
  });

  test("becomes store rows with no identity for them", async () => {
    const rows = flattenMatch(
      decodePersonalMatch(
        encodePersonalMatch(
          cleanPersonalMatch(await personalTestMatch(), erased(CY)),
        ),
      ),
    );
    expect(rows).toHaveLength(PLAYERS);
    expect(rows[CY]).toMatchObject({
      puuid: null,
      participant_kind: "unresolved",
      riot_id_game_name: null,
      riot_id_tagline: "",
      summoner_name: null,
    });
    expect(rows[0]?.puuid).toBe(personalTestPlayer(0));
  });
});

describe("the file", () => {
  test("holds the whole document", async () => {
    const raw = LooseMatchSchema.parse(await personalTestMatch());
    seatOf(raw, 1)["later"] = 7;
    const match = RawMatchSchema.parse(raw);
    expect(decodePersonalMatch(encodePersonalMatch(match))).toEqual(match);
  });

  test("can't be written half cleaned", async () => {
    const match = await personalTestMatch();
    const cleaned = cleanPersonalMatch(match, erased(CY));
    const metadataLeft = { ...cleaned, metadata: match.metadata };
    const nameLeft = {
      ...cleaned,
      info: {
        ...cleaned.info,
        participants: cleaned.info.participants.map((participant, index) =>
          index === CY
            ? { ...participant, riotIdGameName: personalTestName(CY) }
            : participant,
        ),
      },
    };
    expect(() => encodePersonalMatch(metadataLeft)).toThrow(
      "names a player no row does",
    );
    expect(() => encodePersonalMatch(nameLeft)).toThrow("still names them");
  });
});

describe("Riot's answer", () => {
  test("is taken only for the game asked for", async () => {
    const match = await personalTestMatch();
    expect(parsePersonalRiotMatch(match, GAME)).toEqual(match);
    for (const raw of [
      match,
      { ...match, info: null, secret: personalTestPlayer(0) },
      null,
    ]) {
      const other = RiotMatchIdSchema.parse("EUW1_7100000002");
      expect(() => parsePersonalRiotMatch(raw, other)).toThrow(
        /^Personal Riot read failed: riot_invalid$/u,
      );
    }
  });

  test("counts bots as nobody", async () => {
    const match = await personalTestMatch();
    const withBot = {
      ...match,
      info: {
        ...match.info,
        participants: match.info.participants.map((participant, index) =>
          index === PLAYERS - 1
            ? { ...participant, puuid: "BOT" }
            : participant,
        ),
      },
      metadata: {
        ...match.metadata,
        participants: [...match.metadata.participants.slice(0, -1), "BOT"],
      },
    };
    expect(participantHashesOf(withBot)).toHaveLength(PLAYERS - 1);
    expect(decodePersonalMatch(encodePersonalMatch(withBot))).toEqual(withBot);
  });
});
