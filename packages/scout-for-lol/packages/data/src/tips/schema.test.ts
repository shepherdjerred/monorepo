import { describe, expect, test } from "vitest";
import {
  GeneralTipSetSchema,
  GlossaryEntrySchema,
  GlossaryFileSchema,
  MatchupTipSetSchema,
} from "#src/tips/schema.ts";
import {
  AHRI,
  CHARMED,
  ahriMidGeneralSet,
  ahriSyndraMidSets,
} from "#src/tips/tips.fixture.ts";

const HASH = "a".repeat(64);

/** Through JSON text, as the generator writes and readers parse. */
function roundTrip(value: unknown): unknown {
  const text = JSON.stringify(value);
  const parsed: unknown = JSON.parse(text);
  return parsed;
}

describe("tip schemas", () => {
  test("tip sets and glossary entries round-trip through JSON", () => {
    const { forward, reverse } = ahriSyndraMidSets(HASH);
    const general = ahriMidGeneralSet(HASH);
    expect(MatchupTipSetSchema.parse(roundTrip(forward))).toEqual(forward);
    expect(GeneralTipSetSchema.parse(roundTrip(general))).toEqual(general);
    expect(GlossaryEntrySchema.parse(roundTrip(CHARMED))).toEqual(CHARMED);
    expect(
      GlossaryFileSchema.parse(
        roundTrip({ schemaVersion: 1, entries: [CHARMED] }),
      ).entries,
    ).toEqual([CHARMED]);
    expect(reverse.champion).not.toBe(forward.champion);
  });

  test("rejects tips over the 240-character ceiling and tip counts out of range", () => {
    const { forward } = ahriSyndraMidSets(HASH);
    const longTip = { text: "x".repeat(241), cites: [] };
    expect(
      MatchupTipSetSchema.safeParse({
        ...forward,
        tips: [longTip, ...forward.tips.slice(1)],
      }).success,
    ).toBe(false);
    expect(
      MatchupTipSetSchema.safeParse({
        ...forward,
        tips: forward.tips.slice(0, 2),
      }).success,
    ).toBe(false);
    const tooMany = Array.from({ length: 21 }, () => forward.tips[0]);
    expect(
      MatchupTipSetSchema.safeParse({ ...forward, tips: tooMany }).success,
    ).toBe(false);
    const general = ahriMidGeneralSet(HASH);
    expect(
      GeneralTipSetSchema.safeParse({
        ...general,
        tips: general.tips.slice(0, 2),
      }).success,
    ).toBe(false);
  });

  test("rejects mirror matchups, bad hashes, unknown cite kinds and long definitions", () => {
    const { forward } = ahriSyndraMidSets(HASH);
    expect(
      MatchupTipSetSchema.safeParse({ ...forward, opponent: AHRI }).success,
    ).toBe(false);
    expect(
      MatchupTipSetSchema.safeParse({ ...forward, inputHash: "abc" }).success,
    ).toBe(false);
    expect(
      MatchupTipSetSchema.safeParse({
        ...forward,
        tips: [
          { text: "Push.", cites: [{ kind: "winRate", value: 0.5 }] },
          ...forward.tips.slice(1),
        ],
      }).success,
    ).toBe(false);
    expect(
      GlossaryEntrySchema.safeParse({ ...CHARMED, definition: "x".repeat(201) })
        .success,
    ).toBe(false);
  });

  test("glossary file rejects duplicate ids", () => {
    expect(
      GlossaryFileSchema.safeParse({
        schemaVersion: 1,
        entries: [CHARMED, CHARMED],
      }).success,
    ).toBe(false);
  });
});
