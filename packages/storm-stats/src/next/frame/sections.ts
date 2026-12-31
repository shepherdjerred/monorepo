import type { SiteSection } from "@shepherdjerred/storm-theme/navigation";
import type { NextPageId } from "@shepherdjerred/storm-stats/shared/next/pages.ts";

export type FrameSection = SiteSection & {
  /** The pages that belong to it. */
  readonly pages: readonly NextPageId[];
};

/** The Stats tab's pages, in the section bar and the phone menu. */
export const STATS_SECTIONS = [
  { id: "overview", title: "Overview", href: "/", pages: ["overview"] },
  { id: "perks", title: "Perks", href: "/perks", pages: ["perks", "perk"] },
  { id: "towns", title: "Towns", href: "/towns", pages: ["towns", "town"] },
  {
    id: "economy",
    title: "Economy",
    href: "/economy",
    pages: ["economy", "items", "item"],
  },
  {
    id: "players",
    title: "Players",
    href: "/players",
    pages: ["players", "player"],
  },
  {
    id: "leaderboards",
    title: "Leaderboards",
    href: "/leaderboards",
    pages: ["leaderboards"],
  },
  {
    id: "adventure",
    title: "Adventure",
    href: "/adventure",
    pages: ["adventure"],
  },
  {
    id: "worlds",
    title: "Worlds",
    href: "/worlds",
    pages: ["worlds", "world"],
  },
  { id: "games", title: "Games", href: "/games", pages: ["games"] },
  {
    id: "server",
    title: "Server and trends",
    href: "/server",
    pages: ["server"],
  },
] as const satisfies readonly FrameSection[];

/**
 * The Events tab. Only the redesigned site shows it, so it is not in the shared
 * navigation.json, which the forum and Docs also list.
 */
export const EVENTS_TAB = {
  id: "events",
  title: "Events",
  href: "/events",
  pages: ["events", "event"],
} as const satisfies FrameSection;

/** The Events tab's own section bar. */
export const EVENTS_SECTIONS: readonly SiteSection[] = [
  { id: "events-now", title: "On now", href: "/events" },
  { id: "events-calendar", title: "Calendar", href: "/events#calendar" },
  { id: "events-year", title: "The year ahead", href: "/events#year" },
  { id: "events-how", title: "How events work", href: "/events#how" },
];

/** Pages the current client still serves, on the staff listener. */
export const STAFF_LINKS: readonly SiteSection[] = [
  { id: "staff-network", title: "Network", href: "/staff/network" },
  { id: "staff-bounces", title: "Joins and bounces", href: "/staff/bounces" },
  { id: "staff-query", title: "Player query", href: "/staff/query" },
];

/** Shown to forum staff on either listener. */
export const MODERATION_LINK: SiteSection = {
  id: "moderation",
  title: "Moderation",
  href: "/moderation",
};

const FRAME_SECTIONS: readonly FrameSection[] = [...STATS_SECTIONS, EVENTS_TAB];

export function sectionOfPage(page: string | undefined): FrameSection | null {
  return (
    FRAME_SECTIONS.find(({ pages }) => pages.some((id) => id === page)) ?? null
  );
}
