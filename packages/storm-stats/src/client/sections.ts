import type { ViewerRole } from "@shepherdjerred/storm-stats/shared/contract.ts";
import { playerProfilePath, type AppRoute } from "./router.ts";

export type SectionLink = {
  readonly href: string;
  readonly label: string;
  readonly current: (route: AppRoute) => boolean;
};

/** The Stats tab's child links, shown in the sub-nav bar. */
export const PUBLIC_SECTIONS: readonly SectionLink[] = [
  { href: "/", label: "Overview", current: (r) => r.kind === "overview" },
  {
    href: "/activity",
    label: "Activity",
    current: (r) => r.kind === "activity",
  },
  {
    href: "/players",
    label: "Players",
    current: (r) => r.kind === "players" || r.kind === "player",
  },
  { href: "/pvp", label: "Combat", current: (r) => r.kind === "pvp" },
  {
    href: "/progression",
    label: "Progression",
    current: (r) => r.kind === "progression",
  },
  {
    href: "/economy",
    label: "Economy & Towns",
    current: (r) => r.kind === "economy",
  },
  {
    href: "/minigames",
    label: "Minigames",
    current: (r) => r.kind === "minigames",
  },
  {
    href: "/server",
    label: "Server",
    current: (r) => r.kind === "server",
  },
];

/** Staff-listener sections; the public listener answers them with 404. */
export const STAFF_SECTIONS: readonly SectionLink[] = [
  {
    href: "/staff/network",
    label: "Network & Geo",
    current: (r) => r.kind === "staff-network",
  },
  {
    href: "/staff/bounces",
    label: "Joins & Bounces",
    current: (r) => r.kind === "staff-bounces",
  },
  {
    href: "/staff/query",
    label: "Player Query",
    current: (r) => r.kind === "staff-query",
  },
];

export type Crumb = { readonly href: string; readonly label: string };

export type BreadcrumbTrail = {
  /** Links above the current page, outermost first. */
  readonly ancestors: readonly Crumb[];
  /** The page itself, or null when the route names nothing that exists. */
  readonly current: Crumb | null;
};

/** What the breadcrumb knows about a profile's player. */
export type TrailPlayer =
  | { readonly kind: "loading" }
  | { readonly kind: "found"; readonly name: string }
  | { readonly kind: "missing" };

const STATS_CRUMB: Crumb = { href: "/", label: "Stats" };

function crumbOf(section: SectionLink): Crumb {
  return { href: section.href, label: section.label };
}

/**
 * The forum-style trail for a route: Stats, then the section, then the
 * player on a profile. The home page has none. A page that does not exist
 * for this viewer (an unknown path, a staff page on the public listener, a
 * player nobody has seen) keeps only the ancestors that do, as the forum's
 * error pages do.
 */
export function buildBreadcrumbTrail(
  route: AppRoute,
  viewerRole: ViewerRole | undefined,
  player: TrailPlayer,
): BreadcrumbTrail | null {
  if (route.kind === "overview") {
    return null;
  }
  const staffSection = STAFF_SECTIONS.find((link) => link.current(route));
  if (staffSection !== undefined) {
    return viewerRole === "staff"
      ? { ancestors: [STATS_CRUMB], current: crumbOf(staffSection) }
      : { ancestors: [STATS_CRUMB], current: null };
  }
  const section = PUBLIC_SECTIONS.find((link) => link.current(route));
  if (section === undefined) {
    return { ancestors: [STATS_CRUMB], current: null };
  }
  if (route.kind !== "player") {
    return { ancestors: [STATS_CRUMB], current: crumbOf(section) };
  }
  const ancestors = [STATS_CRUMB, crumbOf(section)];
  switch (player.kind) {
    case "missing":
      return { ancestors, current: null };
    case "loading":
      return {
        ancestors,
        current: { href: playerProfilePath(route.id), label: route.id },
      };
    case "found":
      return {
        ancestors,
        current: { href: playerProfilePath(route.id), label: player.name },
      };
  }
}
