import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { Breadcrumbs } from "./components/breadcrumbs.tsx";
import { DEFAULT_PLAYERS_QUERY, parseRoute } from "./router.ts";
import { buildBreadcrumbTrail } from "./sections.ts";

const LOADING = { kind: "loading" } as const;

function labels(
  path: string,
  search = "",
  role: "public" | "staff" = "public",
) {
  const trail = buildBreadcrumbTrail(parseRoute(path, search), role, LOADING);
  return trail === null
    ? null
    : [
        ...trail.ancestors.map((crumb) => `${crumb.label} ${crumb.href}`),
        ...(trail.current === null
          ? []
          : [`[${trail.current.label} ${trail.current.href}]`]),
      ];
}

describe("breadcrumb trails", () => {
  test("the home page has none; sections sit under Stats", () => {
    expect(labels("/")).toBeNull();
    expect(labels("/activity")).toEqual(["Stats /", "[Activity /activity]"]);
    expect(labels("/players", "?page=3&q=storm")).toEqual([
      "Stats /",
      "[Players /players]",
    ]);
    expect(labels("/progression", "?tab=skills")).toEqual([
      "Stats /",
      "[Progression /progression]",
    ]);
    expect(labels("/gameplay")).toEqual(["Stats /", "[Minigames /minigames]"]);
    expect(labels("/pvp")).toEqual(["Stats /", "[Combat /pvp]"]);
  });

  test("a profile sits under Players and takes the player's own name", () => {
    const route = parseRoute("/player/jerred", "?tab=combat");
    expect(labels("/player/jerred", "?tab=combat")).toEqual([
      "Stats /",
      "Players /players",
      "[jerred /player/jerred]",
    ]);
    expect(
      buildBreadcrumbTrail(route, "public", { kind: "found", name: "Jerred" })
        ?.current,
    ).toEqual({ href: "/player/jerred", label: "Jerred" });
    expect(buildBreadcrumbTrail(route, "public", { kind: "missing" })).toEqual({
      ancestors: [
        { href: "/", label: "Stats" },
        { href: "/players", label: "Players" },
      ],
      current: null,
    });
  });

  test("pages that do not exist for the viewer keep only real ancestors", () => {
    expect(labels("/nope")).toEqual(["Stats /"]);
    expect(labels("/staff/network")).toEqual(["Stats /"]);
    expect(labels("/staff/network", "", "staff")).toEqual([
      "Stats /",
      "[Network & Geo /staff/network]",
    ]);
    expect(labels("/staff/query", "?town=Altaria", "staff")).toEqual([
      "Stats /",
      "[Player Query /staff/query]",
    ]);
  });

  test("renders the shared theme's markup contract", () => {
    const trail = buildBreadcrumbTrail(
      { kind: "players", query: DEFAULT_PLAYERS_QUERY },
      "public",
      LOADING,
    );
    if (trail === null) throw new Error("expected a trail");
    expect(renderToStaticMarkup(<Breadcrumbs trail={trail} />)).toBe(
      '<nav class="stormSiteBreadcrumbs" aria-label="Breadcrumb"><ol>' +
        '<li><a href="/">Stats</a></li>' +
        '<li><a href="/players" aria-current="page">Players</a></li>' +
        "</ol></nav>",
    );
  });
});
