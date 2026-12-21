import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { ChampionMatchupsPanel } from "./champion-matchups-panel.tsx";

describe("ChampionMatchupsPanel", () => {
  test("renders link chevrons and an expand toggle when more matchups exist than the summary", () => {
    const summaryRows = [
      {
        id: 84,
        name: "Akali",
        slug: "akali",
        winRate: 58.4,
        games: 89,
        lane: null,
        note: null,
        href: "/champions/ahri/middle/vs/akali/",
      },
    ];
    const allRows = [
      ...summaryRows,
      {
        id: 134,
        name: "Syndra",
        slug: "syndra",
        winRate: 47.2,
        games: 72,
        lane: null,
        note: null,
        href: "/champions/ahri/middle/vs/syndra/",
      },
    ];
    const html = renderToStaticMarkup(
      <ChampionMatchupsPanel
        roleName="Mid"
        hasLane={false}
        summarySides={[{ heading: "Does well against", rows: summaryRows }]}
        allSides={[{ heading: "Does well against", rows: allRows }]}
      />,
    );
    expect(html).toContain("champions-vs-chevron");
    expect(html).toContain("Show all 2 Mid matchups");
    expect(html).toContain('aria-expanded="false"');
    expect(html).not.toContain("Syndra");
  });
});
