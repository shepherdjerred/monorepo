import { describe, expect, test } from "vitest";
import {
  abilityTrigger,
  championTrigger,
  gameFactAttributes,
  parseGameFactTrigger,
} from "#src/game-facts/trigger.ts";

describe("game fact triggers", () => {
  test("a champion trigger carries the Data Dragon key and the display name", () => {
    expect(championTrigger(103)).toEqual({
      kind: "champion",
      key: "Ahri",
      name: "Ahri",
    });
    expect(championTrigger(62)).toEqual({
      kind: "champion",
      key: "MonkeyKing",
      name: "Wukong",
    });
  });

  test("an ability trigger is named like its fact file", () => {
    expect(abilityTrigger(103, "E", "Charm")).toEqual({
      kind: "ability",
      key: "Ahri-E",
      name: "Charm",
    });
  });

  test("attributes round-trip through the parser", () => {
    const trigger = { kind: "item", key: "3118", name: "Malignance" } as const;
    const attributes = gameFactAttributes(trigger);
    expect(attributes).toEqual({
      "data-game-fact": "item/3118",
      "data-game-fact-name": "Malignance",
    });
    expect(
      parseGameFactTrigger(
        attributes["data-game-fact"] ?? "",
        attributes["data-game-fact-name"] ?? null,
      ),
    ).toEqual(trigger);
  });

  test("no trigger adds no attributes", () => {
    expect(gameFactAttributes(undefined)).toEqual({});
  });

  test("a malformed trigger throws", () => {
    expect(() => parseGameFactTrigger("item", "Malignance")).toThrow();
    expect(() => parseGameFactTrigger("item/", "Malignance")).toThrow();
    expect(() => parseGameFactTrigger("potion/1", "Potion")).toThrow();
    expect(() => parseGameFactTrigger("item/3118", null)).toThrow();
  });
});
