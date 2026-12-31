import { describe, expect, test } from "vitest";
import { RiotIdPartsSchema, RiotIdSchema } from "./league-account.ts";

describe("RiotIdSchema", () => {
  test("parses Riot IDs with spaces in gameName and tagLine verbatim", () => {
    expect(RiotIdSchema.parse("ward raptors lv1#i beg")).toEqual({
      game_name: "ward raptors lv1",
      tag_line: "i beg",
    });
  });

  test("trims outer whitespace while preserving internal spaces", () => {
    expect(RiotIdSchema.parse("  ward raptors lv1#i beg  ")).toEqual({
      game_name: "ward raptors lv1",
      tag_line: "i beg",
    });
    expect(RiotIdSchema.parse("Onkel Eddy #EUW")).toEqual({
      game_name: "Onkel Eddy ",
      tag_line: "EUW",
    });
    expect(RiotIdSchema.parse("Faker#KR ")).toEqual({
      game_name: "Faker",
      tag_line: "KR",
    });
  });

  test("accepts short lookups, punctuation, combining marks, and format chars", () => {
    expect(RiotIdSchema.parse("Faker#KR")).toEqual({
      game_name: "Faker",
      tag_line: "KR",
    });
    expect(RiotIdSchema.parse("Faker#1")).toEqual({
      game_name: "Faker",
      tag_line: "1",
    });
    for (const gameName of ["ひなた", "Ночной Волк"]) {
      expect(RiotIdSchema.parse(`${gameName}#JP1`)).toEqual({
        game_name: gameName,
        tag_line: "JP1",
      });
    }
    expect(RiotIdSchema.parse("오너#KR1")).toEqual({
      game_name: "오너",
      tag_line: "KR1",
    });
    expect(RiotIdSchema.parse("a#NA1")).toEqual({
      game_name: "a",
      tag_line: "NA1",
    });
    expect(RiotIdSchema.parse("Gen.G#KR1")).toEqual({
      game_name: "Gen.G",
      tag_line: "KR1",
    });
    expect(RiotIdSchema.parse("ไทยหายจน ทนหายใจ#ahh")).toEqual({
      game_name: "ไทยหายจน ทนหายใจ",
      tag_line: "ahh",
    });
    expect(RiotIdSchema.parse(`${"Việt".normalize("NFD")}#3636`)).toEqual({
      game_name: "Việt".normalize("NFD"),
      tag_line: "3636",
    });
    expect(RiotIdSchema.parse("\u{200B}\u{200B}A\u{200B}#NA1")).toEqual({
      game_name: "\u{200B}\u{200B}A\u{200B}",
      tag_line: "NA1",
    });
  });

  test.each([
    ["empty string", ""],
    ["missing hash", "Summoner"],
    ["multiple hashes", "foo#bar#baz"],
    ["empty game name", "#NA1"],
    ["empty tag line", "Summoner#"],
    ["blank game name", "   #NA1"],
    ["blank tag line", "Summoner#   "],
    ["both blank", "   #   "],
    ["game name over 16 chars", `${"a".repeat(17)}#NA1`],
    ["tag line over 5 chars", "Faker#123456"],
    ["newline in game name", "Fa\nker#KR1"],
    ["tab in tag line", "Faker#K\tR1"],
    ["unicode line separator", "Faker\u{2028}#KR1"],
  ])("rejects %s with the boundary format message", (_label, input) => {
    const parsed = RiotIdSchema.safeParse(input);
    expect(parsed.success).toBe(false);
    if (parsed.success) return;
    expect(
      parsed.error.issues.some((issue) =>
        issue.message.includes(
          "Riot ID must be in the format <game_name>#<tag_line>",
        ),
      ),
    ).toBe(true);
  });
});

describe("RiotIdPartsSchema", () => {
  test("accepts valid structured parts including spaces and 1-2 char values", () => {
    expect(
      RiotIdPartsSchema.parse({
        game_name: "ward raptors lv1",
        tag_line: "i beg",
      }),
    ).toEqual({ game_name: "ward raptors lv1", tag_line: "i beg" });
    expect(
      RiotIdPartsSchema.parse({ game_name: "Faker", tag_line: "KR " }),
    ).toEqual({ game_name: "Faker", tag_line: "KR " });
    expect(
      RiotIdPartsSchema.parse({ game_name: "오너", tag_line: "1" }),
    ).toEqual({ game_name: "오너", tag_line: "1" });
  });

  test("rejects blank, overlong, hash-containing, or control-char parts", () => {
    expect(
      RiotIdPartsSchema.safeParse({ game_name: "   ", tag_line: "NA1" })
        .success,
    ).toBe(false);
    expect(
      RiotIdPartsSchema.safeParse({ game_name: "Faker", tag_line: "   " })
        .success,
    ).toBe(false);
    expect(
      RiotIdPartsSchema.safeParse({ game_name: "Fa#ker", tag_line: "KR1" })
        .success,
    ).toBe(false);
    expect(
      RiotIdPartsSchema.safeParse({ game_name: "Faker", tag_line: "123456" })
        .success,
    ).toBe(false);
    expect(
      RiotIdPartsSchema.safeParse({ game_name: "Faker", tag_line: "K\nR" })
        .success,
    ).toBe(false);
  });
});
