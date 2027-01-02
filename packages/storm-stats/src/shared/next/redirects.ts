import { pathSegments } from "./pages.ts";

/**
 * Where a `?tab=` of an old page went. An old page's key is its first path
 * segment; its `default` is the address without a tab, or with an unknown one.
 */
type OldPage = {
  readonly default: string;
  readonly tabs?: Readonly<Record<string, string>>;
};

const GAMES: OldPage = {
  default: "/games",
  tabs: {
    rwf: "/games#search-and-destroy",
    bots: "/games#bots",
    arena: "/games#colosseum",
    duels: "/games#duels",
  },
};

export const OLD_PAGES: Readonly<Record<string, OldPage>> = {
  activity: { default: "/server#activity" },
  explore: { default: "/server#activity" },
  pvp: { default: "/adventure#mobs" },
  progression: {
    default: "/adventure#unlocks",
    tabs: {
      skills: "/perks",
      shards: "/adventure#shards",
      quests: "/adventure#quests",
      seasonal: "/events",
    },
  },
  economy: {
    default: "/economy",
    tabs: {
      market: "/economy#market",
      balances: "/economy#holders",
      ledger: "/economy#flows",
      towns: "/towns",
      creative: "/worlds/creative",
    },
  },
  minigames: GAMES,
  gameplay: GAMES,
};

/** Tabs of the old profile that are now sections; the others are still tabs. */
export const OLD_PROFILE_TABS: Readonly<Record<string, string>> = {
  overview: "",
  progression: "#progress",
  survival: "#survival",
  combat: "#fighting",
  economy: "#trade",
  minigames: "#games",
};

type Address = {
  readonly pathname: string;
  /** With its `?`, or empty. */
  readonly search: string;
  /** With its `#`, or empty. A server never sees it. */
  readonly hash?: string;
};

/** `target` with the query's other parameters kept, before its fragment. */
function withQuery(target: string, params: URLSearchParams): string {
  const [path = "", fragment] = target.split("#");
  const query = params.toString();
  return `${path}${query === "" ? "" : `?${query}`}${fragment === undefined ? "" : `#${fragment}`}`;
}

function profileAddress(
  id: string,
  tab: string,
  params: URLSearchParams,
): string | null {
  return Object.hasOwn(OLD_PROFILE_TABS, tab)
    ? withQuery(
        `/player/${encodeURIComponent(id)}${OLD_PROFILE_TABS[tab] ?? ""}`,
        params,
      )
    : null;
}

function pageAddress(
  page: OldPage,
  tab: string,
  params: URLSearchParams,
): string {
  const { tabs = {} } = page;
  return withQuery(
    (Object.hasOwn(tabs, tab) ? tabs[tab] : undefined) ?? page.default,
    params,
  );
}

/**
 * The server page keeps its address, so only a link that chose a window or a
 * sample, and no section, means the old health page.
 */
function healthAddress(params: URLSearchParams, hash: string): string | null {
  return hash === "" && (params.has("window") || params.has("at"))
    ? withQuery("/server#health", params)
    : null;
}

/**
 * The new address of an old one, or null when it needs no redirect. Only `tab`
 * is dropped: filters, `?match=` and the rest move with the page.
 */
export function newAddress({
  pathname,
  search,
  hash = "",
}: Address): string | null {
  const [first, second, ...rest] = pathSegments(pathname) ?? [];
  if (first === undefined || rest.length > 0) return null;
  const params = new URLSearchParams(search);
  const tab = params.get("tab");
  params.delete("tab");

  if (second !== undefined)
    return first === "player" && tab !== null
      ? profileAddress(second, tab, params)
      : null;
  if (first === "server") return healthAddress(params, hash);
  const page = Object.hasOwn(OLD_PAGES, first) ? OLD_PAGES[first] : undefined;
  if (page === undefined || (tab === null && page.default === pathname))
    return null;
  return pageAddress(page, tab ?? "", params);
}

/**
 * The same for a server, which can't see a fragment: a redirect that changed
 * only the fragment would repeat forever, so the client does that one.
 */
export function serverRedirect(address: Address): string | null {
  const target = newAddress(address);
  if (target === null) return null;
  const [withoutFragment] = target.split("#");
  return withoutFragment === `${address.pathname}${address.search}`
    ? null
    : target;
}
