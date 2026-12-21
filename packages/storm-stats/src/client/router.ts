import { useSyncExternalStore } from "react";
import {
  ActivityGroupSchema,
  PlatformSchema,
  PlayerSortFieldSchema,
  type ActivityGroup,
  type Platform,
  type PlayerSortField,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import {
  ServerHealthWindowSchema,
  type ServerHealthWindow,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { knownPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import {
  formatDocumentTitle,
  matchSpaPath,
  playerPageTitle,
  staticPageTitle,
} from "@shepherdjerred/storm-stats/shared/routes.ts";

export type SortDir = "asc" | "desc";

export type PlayersRouteQuery = {
  readonly q: string;
  readonly group: ActivityGroup | "all";
  readonly platform: Platform | "all";
  readonly sort: PlayerSortField;
  readonly dir: SortDir;
  readonly page: number;
  readonly pageSize: number;
};

export type StaffQueryFilters = {
  readonly registeredAfter: string;
  readonly registeredBefore: string;
  readonly lastSeenAfter: string;
  readonly lastSeenBefore: string;
  readonly minPlaytimeHours: string;
  readonly maxPlaytimeHours: string;
  readonly activityGroups: readonly ActivityGroup[];
  readonly platform: Platform | "all";
  readonly primaryGroup: string;
  readonly town: string;
  readonly joinAddress: string;
  readonly countryCode: string;
  readonly hasBounce: boolean;
};

export const DEFAULT_PLAYERS_QUERY: PlayersRouteQuery = {
  q: "",
  group: "all",
  platform: "all",
  sort: "activePlaytime",
  dir: "desc",
  page: 1,
  pageSize: 25,
};

export const DEFAULT_STAFF_QUERY_FILTERS: StaffQueryFilters = {
  registeredAfter: "",
  registeredBefore: "",
  lastSeenAfter: "",
  lastSeenBefore: "",
  minPlaytimeHours: "",
  maxPlaytimeHours: "",
  activityGroups: [],
  platform: "all",
  primaryGroup: "",
  town: "",
  joinAddress: "",
  countryCode: "",
  hasBounce: false,
};

export type AppRoute =
  | { readonly kind: "overview" }
  | { readonly kind: "activity" }
  | { readonly kind: "players"; readonly query: PlayersRouteQuery }
  | { readonly kind: "player"; readonly id: string; readonly tab: string }
  | { readonly kind: "pvp" }
  | { readonly kind: "progression"; readonly tab: string }
  | { readonly kind: "economy"; readonly tab: string }
  | { readonly kind: "minigames"; readonly tab: string }
  | { readonly kind: "server"; readonly window: ServerHealthWindow }
  | { readonly kind: "moderation" }
  | { readonly kind: "staff-network" }
  | { readonly kind: "staff-bounces" }
  | { readonly kind: "staff-query"; readonly filters: StaffQueryFilters }
  | { readonly kind: "not-found"; readonly pathname: string };

const TAB_ROUTES = {
  progression: [
    "/progression",
    "advancements",
    new Set(["advancements", "skills", "shards", "quests", "seasonal"]),
  ],
  economy: ["/economy", "market", new Set(["market", "towns", "creative"])],
  minigames: ["/minigames", "rwf", new Set(["rwf", "bots", "arena"])],
} as const;
const PLAYER_TABS = new Set([
  "overview",
  "progression",
  "survival",
  "combat",
  "economy",
  "minigames",
  "staff",
]);

function parseTabParam(
  search: string,
  allowed: ReadonlySet<string>,
  fallback: string,
): string {
  const raw = new URLSearchParams(search).get("tab")?.trim();
  return raw !== undefined && allowed.has(raw) ? raw : fallback;
}

function parsePositiveInt(raw: string | null, fallback: number, max: number) {
  const parsed =
    raw === null || raw.length === 0 ? Number.NaN : Number.parseInt(raw, 10);
  return !Number.isFinite(parsed) || parsed < 1
    ? fallback
    : Math.min(parsed, max);
}

export function parsePlayersQuery(search: string): PlayersRouteQuery {
  const params = new URLSearchParams(search);
  const groupParsed = ActivityGroupSchema.safeParse(params.get("group"));
  const platformParsed = PlatformSchema.safeParse(params.get("platform"));
  const sortParsed = PlayerSortFieldSchema.safeParse(params.get("sort"));
  return {
    q: (params.get("q") ?? "").trim(),
    group: groupParsed.success ? groupParsed.data : "all",
    platform: platformParsed.success ? platformParsed.data : "all",
    sort: sortParsed.success ? sortParsed.data : "activePlaytime",
    dir: params.get("dir") === "asc" ? "asc" : "desc",
    page: parsePositiveInt(params.get("page"), 1, 10_000),
    pageSize: parsePositiveInt(params.get("pageSize"), 25, 100),
  };
}

function parseActivityGroupsParam(params: URLSearchParams): ActivityGroup[] {
  const seen = new Set<ActivityGroup>();
  for (const raw of params.getAll("activityGroups")) {
    for (const token of raw.split(",")) {
      const parsed = ActivityGroupSchema.safeParse(token.trim());
      if (parsed.success) {
        seen.add(parsed.data);
      }
    }
  }
  return [...seen];
}

export function parseStaffQueryFilters(search: string): StaffQueryFilters {
  const params = new URLSearchParams(search);
  const get = (key: string): string => (params.get(key) ?? "").trim();
  const platformParsed = PlatformSchema.safeParse(params.get("platform"));
  const hasBounceRaw = params.get("hasBounce");
  return {
    registeredAfter: get("registeredAfter"),
    registeredBefore: get("registeredBefore"),
    lastSeenAfter: get("lastSeenAfter"),
    lastSeenBefore: get("lastSeenBefore"),
    minPlaytimeHours: get("minPlaytimeHours"),
    maxPlaytimeHours: get("maxPlaytimeHours"),
    activityGroups: parseActivityGroupsParam(params),
    platform: platformParsed.success ? platformParsed.data : "all",
    primaryGroup: get("primaryGroup"),
    town: get("town"),
    joinAddress: get("joinAddress"),
    countryCode: get("countryCode").toUpperCase(),
    hasBounce: hasBounceRaw === "true" || hasBounceRaw === "1",
  };
}

export function parseRoute(pathname: string, search = ""): AppRoute {
  const matched = matchSpaPath(pathname);
  switch (matched.kind) {
    case "players":
      return { kind: "players", query: parsePlayersQuery(search) };
    case "player":
      return {
        kind: "player",
        id: matched.id,
        tab: parseTabParam(search, PLAYER_TABS, "overview"),
      };
    case "progression":
    case "economy":
    case "minigames": {
      const [, fallback, allowed] = TAB_ROUTES[matched.kind];
      return {
        kind: matched.kind,
        tab: parseTabParam(search, allowed, fallback),
      };
    }
    case "gameplay": {
      const [, fallback, allowed] = TAB_ROUTES.minigames;
      return {
        kind: "minigames",
        tab: parseTabParam(search, allowed, fallback),
      };
    }
    case "server": {
      const parsed = ServerHealthWindowSchema.safeParse(
        new URLSearchParams(search).get("window"),
      );
      return { kind: "server", window: parsed.success ? parsed.data : "24h" };
    }
    case "staff-query":
      return { kind: "staff-query", filters: parseStaffQueryFilters(search) };
    case "overview":
    case "activity":
    case "pvp":
    case "staff-network":
    case "staff-bounces":
    case "moderation":
    case "not-found":
      return matched;
  }
}

export function buildPlayersSearchParams(
  query: PlayersRouteQuery,
  omitDefaults: boolean,
): URLSearchParams {
  const params = new URLSearchParams();
  const entries: readonly (readonly [boolean, string, string])[] = [
    [query.q.length > 0, "q", query.q],
    [query.group !== "all", "group", query.group],
    [query.platform !== "all", "platform", query.platform],
    [!omitDefaults || query.sort !== "activePlaytime", "sort", query.sort],
    [!omitDefaults || query.dir !== "desc", "dir", query.dir],
    [!omitDefaults || query.page > 1, "page", String(query.page)],
    [
      !omitDefaults || query.pageSize !== 25,
      "pageSize",
      String(query.pageSize),
    ],
  ];
  for (const [include, key, value] of entries) {
    if (include) {
      params.set(key, value);
    }
  }
  return params;
}

export function buildPlayersSearch(query: PlayersRouteQuery): string {
  const s = buildPlayersSearchParams(query, true).toString();
  return s.length === 0 ? "" : `?${s}`;
}

const STAFF_STRING_FILTER_KEYS = [
  "registeredAfter",
  "registeredBefore",
  "lastSeenAfter",
  "lastSeenBefore",
  "minPlaytimeHours",
  "maxPlaytimeHours",
  "primaryGroup",
  "town",
  "joinAddress",
] as const;

export function buildStaffQuerySearch(filters: StaffQueryFilters): string {
  const params = new URLSearchParams();
  for (const key of STAFF_STRING_FILTER_KEYS) {
    const val = filters[key].trim();
    if (val.length > 0) {
      params.set(key, val);
    }
  }
  const extra: readonly (readonly [boolean, string, string])[] = [
    [
      filters.countryCode.trim().length > 0,
      "countryCode",
      filters.countryCode.trim().toUpperCase(),
    ],
    [
      filters.activityGroups.length > 0,
      "activityGroups",
      filters.activityGroups.join(","),
    ],
    [filters.platform !== "all", "platform", filters.platform],
    [filters.hasBounce, "hasBounce", "true"],
  ];
  for (const [include, key, value] of extra) {
    if (include) {
      params.set(key, value);
    }
  }
  const s = params.toString();
  return s.length === 0 ? "" : `?${s}`;
}

function buildTabHref(
  basePath: string,
  tab: string | undefined,
  defaultTab: string,
  allowed: ReadonlySet<string>,
): string {
  return tab === undefined || tab === defaultTab || !allowed.has(tab)
    ? basePath
    : `${basePath}?tab=${encodeURIComponent(tab)}`;
}

export function playerProfilePath(idOrName: string, tab?: string): string {
  return buildTabHref(
    `/player/${encodeURIComponent(idOrName)}`,
    tab,
    "overview",
    PLAYER_TABS,
  );
}

/**
 * Profile link for a player: by name when it is known, otherwise by UUID (the
 * URL is the only place a UUID may appear).
 */
export function playerProfilePathFor(
  name: string | null | undefined,
  uuid: string,
  tab?: string,
): string {
  return playerProfilePath(knownPlayerName(name, uuid) ?? uuid, tab);
}

export function buildRouteHref(route: AppRoute): string {
  switch (route.kind) {
    case "overview":
      return "/";
    case "activity":
      return "/activity";
    case "pvp":
      return "/pvp";
    case "moderation":
      return "/moderation";
    case "staff-network":
      return "/staff/network";
    case "staff-bounces":
      return "/staff/bounces";
    case "players":
      return `/players${buildPlayersSearch(route.query)}`;
    case "player":
      return playerProfilePath(route.id, route.tab);
    case "progression":
    case "economy":
    case "minigames": {
      const [path, fallback, allowed] = TAB_ROUTES[route.kind];
      return buildTabHref(path, route.tab, fallback, allowed);
    }
    case "server":
      return route.window === "24h"
        ? "/server"
        : `/server?window=${encodeURIComponent(route.window)}`;
    case "staff-query":
      return `/staff/query${buildStaffQuerySearch(route.filters)}`;
    case "not-found":
      return route.pathname;
  }
}

export function getRoutePageTitle(route: AppRoute): string {
  return route.kind === "player"
    ? playerPageTitle(route.id)
    : staticPageTitle(route.kind);
}

const HAS_BROWSER_LOCATION = "location" in globalThis;
const routeListeners = new Set<() => void>();
let routerInitialized = false;
let currentHref = "/";
let cachedRoute: AppRoute = { kind: "overview" };

export function setPageDocumentTitle(pageTitle: string): void {
  if ("document" in globalThis) {
    document.title = formatDocumentTitle(pageTitle);
  }
}

function readLocationSnapshot() {
  const { pathname, search } = globalThis.location;
  return { href: `${pathname}${search}`, route: parseRoute(pathname, search) };
}

function syncFromLocation(): void {
  if (!HAS_BROWSER_LOCATION) {
    return;
  }
  const { href: nextHref, route: nextRoute } = readLocationSnapshot();
  setPageDocumentTitle(getRoutePageTitle(nextRoute));
  if (nextHref === currentHref) {
    return;
  }
  currentHref = nextHref;
  cachedRoute = nextRoute;
  for (const listener of routeListeners) {
    listener();
  }
}

function ensureRouterInitialized(): void {
  if (routerInitialized || !HAS_BROWSER_LOCATION) {
    return;
  }
  routerInitialized = true;
  const snapshot = readLocationSnapshot();
  currentHref = snapshot.href;
  cachedRoute = snapshot.route;
  // The server already titled the first page, as a 404 where this viewer
  // has no such page; keep that until a client-side navigation.
  if ("addEventListener" in globalThis) {
    globalThis.addEventListener("popstate", syncFromLocation);
  }
}

const SERVER_ROUTE: AppRoute = { kind: "overview" };

export function navigate(
  href: string,
  options?: { readonly replace?: boolean; readonly preserveScroll?: boolean },
): void {
  if (!HAS_BROWSER_LOCATION || !("history" in globalThis)) {
    return;
  }
  ensureRouterInitialized();
  const prevPath = globalThis.location.pathname;
  if (options?.replace === true) {
    globalThis.history.replaceState(null, "", href);
  } else {
    globalThis.history.pushState(null, "", href);
  }
  syncFromLocation();
  if (
    options?.preserveScroll !== true &&
    globalThis.location.pathname !== prevPath &&
    "scrollTo" in globalThis
  ) {
    globalThis.scrollTo({ top: 0, left: 0, behavior: "instant" });
  }
}

export function useRoute(): AppRoute {
  return useSyncExternalStore(
    (listener) => {
      ensureRouterInitialized();
      routeListeners.add(listener);
      return () => {
        routeListeners.delete(listener);
      };
    },
    () => {
      ensureRouterInitialized();
      return cachedRoute;
    },
    () => SERVER_ROUTE,
  );
}
