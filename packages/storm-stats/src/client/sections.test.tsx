import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { Breadcrumbs } from "./components/breadcrumbs.tsx";
import { DEFAULT_PLAYERS_QUERY, parseRoute } from "./router.ts";
import { buildBreadcrumbTrail } from "./sections.ts";

function labels(path: string, search = "") {
  const trail = buildBreadcrumbTrail(parseRoute(path, search));
  return trail === null
    ? null
    : trail.map((crumb) => `${crumb.label} ${crumb.href}`);
}

const ROUTED_PATHS = [
  "/activity",
  "/explore",
  "/players",
  "/pvp",
  "/progression",
  "/economy",
  "/minigames",
  "/gameplay",
  "/server",
  "/player/jerred",
  "/staff/network",
  "/staff/bounces",
  "/staff/query",
  "/nope",
];

describe("breadcrumb trails", () => {
  test("the home page has no ancestors and so no trail", () => {
    expect(labels("/")).toBeNull();
  });

  test("sections list only Stats; the page title names the section", () => {
    expect(labels("/activity")).toEqual(["Stats /"]);
    expect(labels("/players", "?page=3&q=storm")).toEqual(["Stats /"]);
    expect(labels("/progression", "?tab=skills")).toEqual(["Stats /"]);
    expect(labels("/gameplay")).toEqual(["Stats /"]);
    expect(labels("/staff/query", "?town=Altaria")).toEqual(["Stats /"]);
  });

  test("a profile, found or not, sits under Stats and Players", () => {
    expect(labels("/player/jerred", "?tab=combat")).toEqual([
      "Stats /",
      "Players /players",
    ]);
  });

  test("an unknown path keeps its would-be parent", () => {
    expect(labels("/nope")).toEqual(["Stats /"]);
  });

  test("no crumb repeats another or links to the page itself", () => {
    for (const path of ROUTED_PATHS) {
      const hrefs = (buildBreadcrumbTrail(parseRoute(path, "")) ?? []).map(
        (crumb) => crumb.href,
      );
      expect(hrefs.length, path).toBeGreaterThan(0);
      expect(new Set(hrefs).size, path).toBe(hrefs.length);
      expect(hrefs, path).not.toContain(path);
    }
  });

  test("renders the shared theme's ancestors-only markup", () => {
    const trail = buildBreadcrumbTrail({
      kind: "player",
      id: "jerred",
      tab: "overview",
    });
    if (trail === null) throw new Error("expected a trail");
    expect(renderToStaticMarkup(<Breadcrumbs trail={trail} />)).toBe(
      '<nav class="stormSiteBreadcrumbs" aria-label="Breadcrumb"><ol>' +
        '<li><a href="/">Stats</a></li>' +
        '<li><a href="/players">Players</a></li>' +
        "</ol></nav>",
    );
    expect(
      renderToStaticMarkup(
        <Breadcrumbs
          trail={
            buildBreadcrumbTrail({
              kind: "players",
              query: DEFAULT_PLAYERS_QUERY,
            }) ?? []
          }
        />,
      ),
    ).not.toContain("aria-current");
  });
});
