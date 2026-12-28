import { beforeEach, describe, expect, test } from "vitest";
import type { StoryCategoryScoreDto } from "@shepherdjerred/orange/shared/categories.ts";
import { PRESET_CATEGORIES } from "@shepherdjerred/orange/shared/preset-categories.ts";
import { readerLinks } from "@shepherdjerred/orange/client/components/story-links.tsx";
import {
  evaluateStoryFilters,
  readLocalFilters,
  writeLocalFilters,
  type ActiveFilter,
} from "./filters.ts";

const X_URL = "https://x.com/alice/status/123";
const PREFS = {
  archiveProvider: "archive-today",
  xMirrorPreference: "original",
} as const;

function score(ruleId: string, probability: number): StoryCategoryScoreDto {
  return {
    ruleId,
    slug: ruleId,
    name: ruleId,
    shortLabel: ruleId,
    isPreset: true,
    probability,
  };
}

function filter(
  id: string,
  action: ActiveFilter["action"],
  threshold: ActiveFilter["threshold"] = "BALANCED",
): ActiveFilter {
  return { id, shortLabel: id, action, threshold, tagColor: "BLUE" };
}

function xReaderUrls(xMirrorPreference: "original" | "xcancel"): string[] {
  return readerLinks(
    { id: 1, url: X_URL },
    { archiveProvider: "none", xMirrorPreference },
  ).map((link) => link.href);
}

beforeEach(() => {
  writeLocalFilters({});
});

describe("evaluateStoryFilters", () => {
  test("applies each filter at its own strictness", () => {
    const scores = [score("ai", 0.6), score("web", 0.6), score("os", 0.6)];
    const result = evaluateStoryFilters(scores, [
      filter("ai", "HIDE", "STRICT"),
      filter("web", "DIM"),
      filter("os", "TAG", "BROAD"),
    ]);
    expect(result.hiddenBy).toEqual([]);
    expect(result.dimmed).toBe(true);
    expect(result.tags.map((tag) => tag.label)).toEqual(["os"]);
  });

  test("never hides a story that has not been scored", () => {
    expect(
      evaluateStoryFilters(undefined, [filter("ai", "HIDE", "BROAD")]).hiddenBy,
    ).toEqual([]);
  });
});

describe("signed-out filters", () => {
  test("survive a reload and ignore damaged storage", () => {
    const id = PRESET_CATEGORIES[0]?.id ?? "";
    writeLocalFilters({ [id]: { action: "HIDE", threshold: "BROAD" } });
    expect(readLocalFilters()[id]?.action).toBe("HIDE");
    expect(readLocalFilters()).toBe(readLocalFilters());

    localStorage.setItem("orange-local-filters", "{broken");
    expect(readLocalFilters()).toEqual({});
  });
});

describe("readerLinks", () => {
  test("prefers copies found in the comments over a guess", () => {
    const links = readerLinks(
      {
        id: 1,
        url: "https://news.example/story",
        mirrors: [
          {
            kind: "archive",
            label: "archive",
            url: "https://archive.ph/abc",
            sourceCommentId: 2,
          },
          {
            kind: "gift",
            label: "gift link",
            url: "https://news.example/story?gift_code=1",
            sourceCommentId: 3,
          },
        ],
      },
      PREFS,
    );
    expect(links.map((link) => [link.label, link.href])).toEqual([
      ["gift link", "https://news.example/story?gift_code=1"],
      ["archive", "https://archive.ph/abc"],
    ]);
  });

  test("offers a reader for X posts unless titles already go to one", () => {
    expect(xReaderUrls("original")).toEqual([
      "https://fxtwitter.com/alice/status/123",
    ]);
    expect(xReaderUrls("xcancel")).toEqual([]);
  });
});
