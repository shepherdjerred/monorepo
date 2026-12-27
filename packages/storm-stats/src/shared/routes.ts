import type { ViewerRole } from "./contract.ts";
import { displayPlayerName } from "./player-name.ts";

/** Public aggregate world-travel counts (`WorldChangesResponse`). */
export const WORLD_CHANGES_API_PATH = "/api/v1/world-changes";
/** Public aggregate protection refusal counts (`ProtectionDenialsResponse`). */
export const PROTECTION_DENIALS_API_PATH = "/api/v1/protection-denials";
/** Public seasonal event progress and leaderboards (`SeasonalOverviewResponse`). */
export const SEASONAL_API_PATH = "/api/v1/seasonal";
/** Staff-only per-player unexpected world changes, on the `:7421` listener. */
export const STAFF_UNEXPECTED_WORLD_CHANGES_API_PATH =
  "/api/staff/world-changes/unexpected";

export type SpaPathMatch =
  | { readonly kind: "overview" }
  | { readonly kind: "activity" }
  | { readonly kind: "explore" }
  | { readonly kind: "players" }
  | { readonly kind: "player"; readonly id: string }
  | { readonly kind: "pvp" }
  | { readonly kind: "progression" }
  | { readonly kind: "economy" }
  | { readonly kind: "minigames" }
  | { readonly kind: "server" }
  | { readonly kind: "gameplay" }
  | { readonly kind: "moderation" }
  | { readonly kind: "staff-network" }
  | { readonly kind: "staff-bounces" }
  | { readonly kind: "staff-query" }
  | { readonly kind: "not-found"; readonly pathname: string };

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment);
  } catch {
    return segment;
  }
}

const SINGLE_SEGMENT_ROUTES: ReadonlyMap<string, SpaPathMatch> = new Map([
  ["activity", { kind: "activity" }],
  ["explore", { kind: "explore" }],
  ["players", { kind: "players" }],
  ["pvp", { kind: "pvp" }],
  ["progression", { kind: "progression" }],
  ["economy", { kind: "economy" }],
  ["minigames", { kind: "minigames" }],
  ["server", { kind: "server" }],
  ["gameplay", { kind: "gameplay" }],
  ["moderation", { kind: "moderation" }],
]);

const STAFF_SUBROUTES: ReadonlyMap<string, SpaPathMatch> = new Map([
  ["network", { kind: "staff-network" }],
  ["bounces", { kind: "staff-bounces" }],
  ["query", { kind: "staff-query" }],
]);

export function matchSpaPath(pathname: string): SpaPathMatch {
  const parts = pathname.split("/").filter((part) => part.length > 0);
  const first = parts[0];
  if (first === undefined) {
    return { kind: "overview" };
  }
  if (parts.length === 1) {
    return SINGLE_SEGMENT_ROUTES.get(first) ?? { kind: "not-found", pathname };
  }
  const second = parts[1];
  if (first === "player" && second !== undefined && parts.length === 2) {
    const decoded = decodeSegment(second).trim();
    if (decoded.length > 0) {
      return { kind: "player", id: decoded };
    }
  }
  return first === "staff" && second !== undefined && parts.length === 2
    ? (STAFF_SUBROUTES.get(second) ?? { kind: "not-found", pathname })
    : { kind: "not-found", pathname };
}

export function isValidSpaRoute(pathname: string, viewer: ViewerRole): boolean {
  const matched = matchSpaPath(pathname);
  if (matched.kind === "not-found") {
    return false;
  }
  if (
    viewer === "public" &&
    (matched.kind === "staff-network" ||
      matched.kind === "staff-bounces" ||
      matched.kind === "staff-query")
  ) {
    return false;
  }
  return true;
}

const STATIC_PAGE_TITLES: Readonly<
  Record<Exclude<SpaPathMatch["kind"], "player">, string>
> = {
  overview: "Server Stats",
  activity: "Online Activity & Retention",
  explore: "Explore server activity",
  players: "Player Directory",
  pvp: "PvP & PvE Combat",
  progression: "Progression & Skills",
  economy: "Economy & Towns",
  minigames: "Minigames",
  gameplay: "Minigames",
  moderation: "Moderation",
  server: "Server Health",
  "staff-network": "Network & Geolocation (Staff)",
  "staff-bounces": "Joins & Bounces (Staff)",
  "staff-query": "Player Query Builder (Staff)",
  "not-found": "Page Not Found",
};

/** The page part of a player profile's title, for a name or UUID. */
export function playerPageTitle(idOrName: string): string {
  return `${displayPlayerName(idOrName)} · Player Stats`;
}

/** The page part of the document title for every page but a profile. */
export function staticPageTitle(
  kind: Exclude<SpaPathMatch["kind"], "player">,
): string {
  return STATIC_PAGE_TITLES[kind];
}

/** The page part of the document title for a matched SPA path. */
export function spaPageTitle(match: SpaPathMatch): string {
  return match.kind === "player"
    ? playerPageTitle(match.id)
    : staticPageTitle(match.kind);
}

/** `{Page} | The Storm`, the forum's and docs' title format. */
export function formatDocumentTitle(pageTitle: string): string {
  return `${pageTitle} | The Storm`;
}
