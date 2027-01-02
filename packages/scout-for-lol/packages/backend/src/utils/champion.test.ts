import { describe, expect, test } from "vitest";
import {
  getChampionDisplayName,
  resolveChampionKey,
  getAllChampions,
} from "#src/utils/champion.ts";

describe("Champion utilities", () => {
  describe("getChampionDisplayName", () => {
    test("formats champion names correctly", () => {
      expect(getChampionDisplayName(157)).toBe("Yasuo");
      expect(getChampionDisplayName(4)).toBe("Twisted Fate");
      expect(getChampionDisplayName(64)).toBe("Lee Sin");
      expect(getChampionDisplayName(1)).toBe("Annie");
    });

    // Champions whose twisted-derived name would be wrong (Reksai, Ksante,
    // Monkey King) or unpunctuated (Rek'Sai, K'Sante, Wukong) if produced by
    // any string transform of the enum/asset key. These come straight from
    // `champion.json`'s `name` field, so they're correct.
    test("returns Riot's actual punctuated display name, not a derived string", () => {
      expect(getChampionDisplayName(421)).toBe("Rek'Sai");
      expect(getChampionDisplayName(897)).toBe("K'Sante");
      expect(getChampionDisplayName(9)).toBe("Fiddlesticks");
      expect(getChampionDisplayName(59)).toBe("Jarvan IV");
      expect(getChampionDisplayName(62)).toBe("Wukong");
      expect(getChampionDisplayName(96)).toBe("Kog'Maw");
    });

    // 805 (Locke) is newer than twisted's champion enum (caps at 804) — the
    // old twisted-based implementation returned "Champion 805" here. This is
    // twisted-free (backed by champion.json), so it resolves correctly.
    test("resolves champions newer than twisted's hardcoded enum", () => {
      expect(getChampionDisplayName(805)).toBe("Locke");
    });

    test("handles invalid champion ID", () => {
      const result = getChampionDisplayName(99_999);
      expect(result).toContain("Champion");
      expect(result).toContain("99999");
    });
  });

  describe("resolveChampionKey", () => {
    // Champions whose on-disk Data Dragon asset is camelCase. Every row
    // must round-trip from champion ID to the exact filename on disk —
    // this is the contract the loading-screen feature depends on.
    const cases: readonly (readonly [number, string])[] = [
      [1, "Annie"],
      [4, "TwistedFate"],
      [5, "XinZhao"],
      [9, "Fiddlesticks"],
      [11, "MasterYi"],
      [21, "MissFortune"],
      [36, "DrMundo"],
      [59, "JarvanIV"],
      [62, "MonkeyKing"],
      [64, "LeeSin"],
      [96, "KogMaw"],
      [136, "AurelionSol"],
      [157, "Yasuo"],
      [223, "TahmKench"],
      [421, "RekSai"],
      [897, "KSante"],
      [888, "Renata"],
      // 805 (Locke) is newer than twisted's champion enum (caps at 804). The
      // champion.json id→key fallback must still resolve it so the prematch
      // loading screen finds Locke.png instead of a Champion805.png 404.
      [805, "Locke"],
    ];

    test.each(cases)("resolveChampionKey(%i) === %s", (id, expected) => {
      expect(resolveChampionKey(id)).toBe(expected);
    });

    test("falls back for invalid champion id", () => {
      expect(resolveChampionKey(99_999)).toBe("Champion99999");
    });
  });

  describe("getAllChampions", () => {
    test("returns array of champions", () => {
      const champions = getAllChampions();
      expect(champions.length).toBeGreaterThan(100); // Should have many champions
      expect(champions.every((c) => c.id > 0)).toBe(true);
      expect(champions.every((c) => c.name.length > 0)).toBe(true);
    });

    test("champions are sorted alphabetically", () => {
      const champions = getAllChampions();
      for (let i = 1; i < champions.length; i++) {
        const prev = champions[i - 1];
        const curr = champions[i];
        if (prev && curr) {
          expect(prev.name.localeCompare(curr.name)).toBeLessThanOrEqual(0);
        }
      }
    });

    test("does not include empty champion", () => {
      const champions = getAllChampions();
      expect(
        champions.find((c) => c.name.toLowerCase().includes("empty")),
      ).toBeUndefined();
    });

    test("includes well-known champions", () => {
      const champions = getAllChampions();
      const names = champions.map((c) => c.name);
      expect(names).toContain("Yasuo");
      expect(names).toContain("Twisted Fate");
      expect(names).toContain("Lee Sin");
      expect(names).toContain("Annie");
    });
  });
});
