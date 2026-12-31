import type { PageSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";

/** Sections of the Events page. Old addresses redirect to some of them. */
export const eventsSections = [
  { id: "calendar", label: "Calendar" },
  { id: "year", label: "The year ahead" },
  { id: "how", label: "How events work" },
] as const satisfies readonly PageSection[];
