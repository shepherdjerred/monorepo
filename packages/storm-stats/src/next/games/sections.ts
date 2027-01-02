import type { PageSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";

/** Sections of the Games page. Old addresses redirect to some of them. */
export const gamesSections = [
  { id: "search-and-destroy", label: "Search and Destroy" },
  { id: "kits", label: "Kits" },
  { id: "maps", label: "Maps" },
  { id: "matches", label: "Matches" },
  { id: "bots", label: "Bots" },
  { id: "duels", label: "Duels" },
  { id: "colosseum", label: "Colosseum" },
  { id: "settlement", label: "The Settlement" },
  { id: "rustworks", label: "Rustworks" },
] as const satisfies readonly PageSection[];
