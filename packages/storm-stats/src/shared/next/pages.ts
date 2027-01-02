import {
  STORM_SKILLS,
  STORM_TRACKS,
  WORLD_LABELS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { knownPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import { staticPageTitle } from "@shepherdjerred/storm-stats/shared/routes.ts";
import { EVENT_TITLES } from "./events-titles.ts";

type PageParams = Readonly<Record<string, string>>;

/**
 * One page of the redesigned site. The server answers its address with 200 and
 * its title; the client's route uses the same address.
 */
type NextPage = {
  /** TanStack Router's form: `$name` is a parameter. */
  readonly path: `/${string}`;
  /** What the page is called, or null when no such page exists. */
  readonly title: string | ((params: PageParams) => string | null);
  /** Follows the name in the document title of a page about one thing. */
  readonly group?: string;
  /** Exists for the staff listener only. */
  readonly staff?: true;
};

/** Worlds with a page. The games' own worlds are on /games. */
const WORLD_PAGES = [
  "frontier",
  "world",
  "map2",
  "skylands",
  "world_nether",
  "world_the_end",
  "creative",
] as const;

const PERKS: ReadonlySet<string> = new Set([...STORM_TRACKS, ...STORM_SKILLS]);

/** `deep-freeze`, `oak_log` or `minecraft:tnt_minecart` in words. */
export function inWords(slug: string): string {
  const words = slug
    .replace(/^minecraft:/u, "")
    .replaceAll(/[-_]/gu, " ")
    .replaceAll(/\btnt\b/giu, "TNT")
    .trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

export const NEXT_PAGES = {
  overview: { path: "/", title: "Server Stats" },
  events: { path: "/events", title: "Events" },
  event: {
    path: "/events/$id/$year",
    title: ({ id = "", year = "" }) => {
      const event = EVENT_TITLES.get(id);
      return event === undefined || !/^20\d\d$/u.test(year)
        ? null
        : `${event} ${year}`;
    },
    group: "Events",
  },
  perks: { path: "/perks", title: "Perks" },
  perk: {
    path: "/perks/$id",
    title: ({ id = "" }) => (PERKS.has(id) ? inWords(id) : null),
    group: "Perks",
  },
  towns: { path: "/towns", title: "Towns" },
  town: {
    path: "/towns/$name",
    title: ({ name = "" }) => name,
    group: "Towns",
  },
  economy: { path: "/economy", title: "Economy" },
  items: { path: "/items", title: "Item prices" },
  item: {
    path: "/items/$id",
    title: ({ id = "" }) => (/^[a-z0-9_]+$/u.test(id) ? inWords(id) : null),
    group: "Item prices",
  },
  players: { path: "/players", title: "Players" },
  player: {
    path: "/player/$id",
    // An address by id has no name to show until the page has loaded.
    title: ({ id = "" }) => knownPlayerName(id) ?? "Player",
    group: "Player Stats",
  },
  leaderboards: { path: "/leaderboards", title: "Leaderboards" },
  adventure: { path: "/adventure", title: "Adventure" },
  worlds: { path: "/worlds", title: "Worlds" },
  world: {
    path: "/worlds/$id",
    title: ({ id = "" }) => {
      const world = WORLD_PAGES.find((page) => page === id);
      return world === undefined ? null : WORLD_LABELS[world];
    },
    group: "Worlds",
  },
  games: { path: "/games", title: "Games" },
  server: { path: "/server", title: "Server and trends" },
  staffNetwork: { path: "/staff/network", title: "Network", staff: true },
  staffBounces: {
    path: "/staff/bounces",
    title: "Joins and bounces",
    staff: true,
  },
  staffQuery: { path: "/staff/query", title: "Player query", staff: true },
} as const satisfies Readonly<Record<string, NextPage>>;

export type NextPageId = keyof typeof NEXT_PAGES;

const PAGES: ReadonlyMap<string, NextPage> = new Map(
  Object.entries(NEXT_PAGES),
);

/** Path segments, decoded; null when one is malformed. */
export function pathSegments(pathname: string): readonly string[] | null {
  try {
    return pathname
      .split("/")
      .filter((segment) => segment !== "")
      .map((segment) => decodeURIComponent(segment).trim());
  } catch {
    return null;
  }
}

/** The parameters of `pattern` in `pathname`, or null when it doesn't match. */
export function matchPath(
  pattern: string,
  pathname: string,
  marker = "$",
): PageParams | null {
  const names = pattern.split("/").filter((segment) => segment !== "");
  const values = pathSegments(pathname);
  if (values?.length !== names.length) return null;
  const params: Record<string, string> = {};
  for (const [index, name] of names.entries()) {
    const value = values[index];
    if (value === undefined || value === "") return null;
    if (name.startsWith(marker)) params[name.slice(marker.length)] = value;
    else if (name !== value) return null;
  }
  return params;
}

export type NextPageMatch = {
  readonly id: string;
  /** What the page is called. */
  readonly name: string;
  /** The page part of the document title. */
  readonly title: string;
  readonly staff: boolean;
};

/** The redesigned site's page at an address, or null when it has none. */
export function matchNextPage(pathname: string): NextPageMatch | null {
  for (const [id, page] of PAGES) {
    const params = matchPath(page.path, pathname);
    if (params === null) continue;
    const name =
      typeof page.title === "string" ? page.title : page.title(params);
    if (name === null) return null;
    const { group } = page;
    return {
      id,
      name,
      title: group === undefined ? name : `${name} · ${group}`,
      staff: page.staff === true,
    };
  }
  return null;
}

/** The page part of the document title, "Page Not Found" included. */
export function nextPageTitle(pathname: string): string {
  return matchNextPage(pathname)?.title ?? staticPageTitle("not-found");
}

/**
 * Addresses the redesign has not replaced yet. Both listeners keep serving the
 * current client for them.
 */
export function keepsCurrentClient(pathname: string): boolean {
  return pathSegments(pathname)?.[0] === "moderation";
}
