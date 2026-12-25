import { describe, expect, test } from "vitest";
import satori, { type Font } from "satori";
import type { ClassicMatch } from "@scout-for-lol/data";
import { satoriFontUrl } from "@scout-for-lol/design-system/satori/assets";
import { classicTypography } from "@scout-for-lol/design-system/satori/classic-style";
import {
  preloadChampionImages,
  preloadChampionSplashImages,
} from "#src/game-images/image-cache.ts";
import { classicMatchFixture } from "#src/testing/classic-fixtures.ts";
import {
  ClassicMatchReport,
  CLASSIC_MATCH_BASE_HEIGHT,
  CLASSIC_MATCH_ROW_HEIGHT,
  CLASSIC_MATCH_WIDTH,
  classicMatchHeight,
} from "./report.tsx";

async function testClassicFonts(): Promise<Font[]> {
  const regular = await Bun.file(
    satoriFontUrl("QTFrizQuad/QTFrizQuad.otf"),
  ).arrayBuffer();
  const bold = await Bun.file(
    satoriFontUrl("QTFrizQuad/QTFrizQuad-Bold.otf"),
  ).arrayBuffer();
  return [
    {
      name: classicTypography.family.display,
      data: regular,
      weight: 400,
      style: "normal",
    },
    {
      name: classicTypography.family.display,
      data: bold,
      weight: 700,
      style: "normal",
    },
    {
      name: classicTypography.family.body,
      data: regular,
      weight: 400,
      style: "normal",
    },
    {
      name: classicTypography.family.body,
      data: bold,
      weight: 700,
      style: "normal",
    },
  ];
}

async function renderClassicText(match: ClassicMatch): Promise<string> {
  const championNames = [
    ...match.teams.blue.map((champion) => champion.championName),
    ...match.teams.red.map((champion) => champion.championName),
  ];
  const hero = match.players[0];
  if (hero === undefined) {
    throw new Error("Classic match test fixture has no tracked player");
  }
  await Promise.all([
    preloadChampionImages(championNames),
    preloadChampionSplashImages([hero.champion.championName]),
  ]);
  return satori(ClassicMatchReport({ match }), {
    width: CLASSIC_MATCH_WIDTH,
    height: classicMatchHeight(match),
    fonts: await testClassicFonts(),
    embedFont: false,
  });
}

describe("Classic match report geometry", () => {
  test("uses the approved fixed width and roster-dependent height", () => {
    const match = classicMatchFixture();
    expect(CLASSIC_MATCH_WIDTH).toBe(1920);
    expect(classicMatchHeight(match)).toBe(
      CLASSIC_MATCH_BASE_HEIGHT +
        CLASSIC_MATCH_ROW_HEIGHT *
          (match.teams.blue.length + match.teams.red.length),
    );
    expect(classicMatchHeight(match)).toBe(1200);
  });

  test("displays champion names instead of Classic asset keys", async () => {
    const svg = await renderClassicText(classicMatchFixture(1, 2));

    expect(svg).toContain(">Ahri</text>");
    expect(svg).toContain(">Blitzcrank</text>");
    expect(svg).not.toContain("Jade_");
  });

  test("labels Classic ARAM Mayhem reports with their queue", async () => {
    const svg = await renderClassicText(
      classicMatchFixture(1, 2, "Victory", {
        queueType: "classic aram mayhem",
      }),
    );
    expect(svg).toContain(">ARAM</text>");
    expect(svg).toContain(">MAYHEM</text>");
    expect(svg).toContain(">CLASSIC</text>");
    expect(svg).not.toContain(">ISH</text>");
    expect(svg).not.toContain(">LEAGUE</text>");
  });
});
