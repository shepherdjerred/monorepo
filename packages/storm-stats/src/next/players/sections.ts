import type { PageSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";

/** Sections of a player's page. Old profile tabs redirect to them. */
export const profileSections = [
  { id: "perks", label: "Perks" },
  { id: "progress", label: "Progress" },
  { id: "survival", label: "Survival" },
  { id: "fighting", label: "Fighting" },
  { id: "trade", label: "Towns and trade" },
  { id: "games", label: "Games" },
] as const satisfies readonly PageSection[];
