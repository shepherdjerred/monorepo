import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { MatchupPicker } from "./matchup-picker.tsx";
import {
  filterMatchupOptions,
  resolveMatchupSubmission,
  type MatchupPickerOption,
} from "./matchup-picker-model.ts";

const OPPONENTS: MatchupPickerOption[] = [
  {
    id: 84,
    name: "Akali",
    href: "/champions/ahri/middle/vs/akali/",
    detail: "58.4% · 89 games",
  },
  {
    id: 134,
    name: "Syndra",
    href: "/champions/ahri/middle/vs/syndra/",
    detail: "47.2% · 72 games",
  },
  {
    id: 517,
    name: "Sylas",
    href: "/champions/ahri/middle/vs/sylas/",
    detail: "51.0% · 61 games",
  },
  {
    id: 157,
    name: "Yasuo",
    href: "/champions/ahri/middle/vs/yasuo/",
    detail: "53.1% · 55 games",
  },
  {
    id: 1,
    name: "Annie",
    href: "/champions/ahri/middle/vs/annie/",
    detail: "52.0% · 20 games",
  },
];

describe("filterMatchupOptions", () => {
  test("returns all opponents in source order when query is blank", () => {
    expect(filterMatchupOptions(OPPONENTS, "   ").map((o) => o.name)).toEqual([
      "Akali",
      "Syndra",
      "Sylas",
      "Yasuo",
      "Annie",
    ]);
  });

  test("ranks prefix matches before substring matches while keeping order within each tier", () => {
    expect(filterMatchupOptions(OPPONENTS, "a").map((o) => o.name)).toEqual([
      "Akali",
      "Annie",
      "Syndra",
      "Sylas",
      "Yasuo",
    ]);
    expect(filterMatchupOptions(OPPONENTS, "sy").map((o) => o.name)).toEqual([
      "Syndra",
      "Sylas",
    ]);
  });

  test("returns an empty array when no opponent matches", () => {
    expect(filterMatchupOptions(OPPONENTS, "zzz")).toEqual([]);
  });
});

describe("resolveMatchupSubmission", () => {
  test("prefers an explicit highlight, then an exact match, then the first filtered match", () => {
    const sylas = OPPONENTS[2];
    expect(resolveMatchupSubmission(OPPONENTS, "sy", sylas)?.name).toBe(
      "Sylas",
    );
    expect(resolveMatchupSubmission(OPPONENTS, "syndra")?.name).toBe("Syndra");
    expect(resolveMatchupSubmission(OPPONENTS, "syl")?.name).toBe("Sylas");
    expect(resolveMatchupSubmission(OPPONENTS, "")).toBeUndefined();
    expect(resolveMatchupSubmission(OPPONENTS, "zzz")).toBeUndefined();
  });
});

describe("MatchupPicker", () => {
  test("renders an accessible combobox, Compare submit button, and top quick-pick links", () => {
    const html = renderToStaticMarkup(
      <MatchupPicker championName="Ahri" opponents={OPPONENTS} />,
    );
    expect(html).toContain("Ahri vs.");
    expect(html).toContain('role="combobox"');
    expect(html).toContain('name="opponent"');
    expect(html).toContain("Compare");
    expect(html).toContain('href="/champions/ahri/middle/vs/akali/"');
    expect(html).toContain('href="/champions/ahri/middle/vs/yasuo/"');
    expect(html).not.toContain('href="/champions/ahri/middle/vs/annie/"');
  });

  test("renders nothing when no opponents are available", () => {
    expect(
      renderToStaticMarkup(
        <MatchupPicker championName="Ahri" opponents={[]} />,
      ),
    ).toBe("");
  });
});
