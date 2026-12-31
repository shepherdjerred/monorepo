import type { PageSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";

/** Sections of the Economy page. Old addresses redirect to some of them. */
export const economySections = [
  { id: "flows", label: "Where crystals flow" },
  { id: "holders", label: "Who holds them" },
  { id: "market", label: "Market" },
] as const satisfies readonly PageSection[];
