import type { SiteSection } from "@shepherdjerred/storm-theme/navigation";
import type { AppRoute } from "./router.ts";

export type SectionLink = {
  /** Stable id; the drawer marks each link with it (data-storm-section). */
  readonly id: string;
  readonly href: string;
  readonly label: string;
  readonly current: (route: AppRoute) => boolean;
};

/** The Stats tab's child links, shown in the sub-nav bar. */
export const PUBLIC_SECTIONS: readonly SectionLink[] = [
  {
    id: "overview",
    href: "/",
    label: "Overview",
    current: (r) => r.kind === "overview",
  },
  {
    id: "activity",
    href: "/activity",
    label: "Activity",
    current: (r) => r.kind === "activity",
  },
  {
    id: "explore",
    href: "/explore",
    label: "Explore",
    current: (r) => r.kind === "explore",
  },
  {
    id: "players",
    href: "/players",
    label: "Players",
    current: (r) => r.kind === "players" || r.kind === "player",
  },
  {
    id: "combat",
    href: "/pvp",
    label: "Combat",
    current: (r) => r.kind === "pvp",
  },
  {
    id: "progression",
    href: "/progression",
    label: "Progression",
    current: (r) => r.kind === "progression",
  },
  {
    id: "economy",
    href: "/economy",
    label: "Economy & Towns",
    current: (r) => r.kind === "economy",
  },
  {
    id: "minigames",
    href: "/minigames",
    label: "Minigames",
    current: (r) => r.kind === "minigames",
  },
  {
    id: "server",
    href: "/server",
    label: "Server",
    current: (r) => r.kind === "server",
  },
];

/** The public sections as the shared navigation lists them. */
export const PUBLIC_SITE_SECTIONS: readonly SiteSection[] = PUBLIC_SECTIONS.map(
  ({ id, label, href }) => ({ id, title: label, href }),
);

/** Staff-listener sections; the public listener answers them with 404. */
export const STAFF_SECTIONS: readonly SectionLink[] = [
  {
    id: "staff-network",
    href: "/staff/network",
    label: "Network & Geo",
    current: (r) => r.kind === "staff-network",
  },
  {
    id: "staff-bounces",
    href: "/staff/bounces",
    label: "Joins & Bounces",
    current: (r) => r.kind === "staff-bounces",
  },
  {
    id: "staff-query",
    href: "/staff/query",
    label: "Player Query",
    current: (r) => r.kind === "staff-query",
  },
];

/** This section requires XenForo staff authorization on either listener. */
export const MODERATION_SECTION: SectionLink = {
  id: "moderation",
  href: "/moderation",
  label: "Moderation",
  current: (r) => r.kind === "moderation",
};

export type Crumb = { readonly href: string; readonly label: string };

const STATS_CRUMB: Crumb = { href: "/", label: "Stats" };

/**
 * The forum-style trail for a route: its ancestors only, outermost first,
 * with the page's own title below it naming the current page. Every page
 * sits under Stats, and a profile also sits under Players; the home page has
 * no ancestors and so no trail. Pages that do not exist for the viewer (an
 * unknown path, a staff page on the public listener, a player nobody has
 * seen) share their would-be parents' trail, as the forum's error pages do.
 */
export function buildBreadcrumbTrail(route: AppRoute): readonly Crumb[] | null {
  if (route.kind === "overview") {
    return null;
  }
  const ancestors: Crumb[] = [STATS_CRUMB];
  if (route.kind === "player") {
    const players = PUBLIC_SECTIONS.find((link) => link.current(route));
    if (players === undefined) {
      throw new Error("the player profile has no section in PUBLIC_SECTIONS");
    }
    ancestors.push({ href: players.href, label: players.label });
  }
  return ancestors;
}
