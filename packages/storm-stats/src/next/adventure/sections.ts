import type { PageSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";

/** Sections of the Adventure page. Old addresses redirect to some of them. */
export const adventureSections = [
  { id: "unlocks", label: "Unlocks" },
  { id: "shards", label: "Storm Shards" },
  { id: "spells", label: "Spells" },
  { id: "quests", label: "Quests" },
  { id: "mobs", label: "Mobs and bosses" },
] as const satisfies readonly PageSection[];
