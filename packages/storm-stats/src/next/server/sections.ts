import type { PageSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";

/** Sections of the Server and trends page. Old addresses redirect to some of them. */
export const serverSections = [
  { id: "activity", label: "Activity" },
  { id: "new-players", label: "New players" },
  { id: "coming-back", label: "Coming back" },
  { id: "community", label: "Community" },
  { id: "health", label: "Health" },
] as const satisfies readonly PageSection[];

export type ServerSectionId = (typeof serverSections)[number]["id"];

/**
 * The address filters each section's report refuses. A link to the section
 * drops these and keeps everything else.
 */
export const REFUSED_FILTERS: Readonly<
  Partial<Record<ServerSectionId, readonly string[]>>
> = {
  activity: ["cohort", "horizon", "result"],
  "coming-back": ["day"],
  community: [
    "platform",
    "group",
    "milestone",
    "outcome",
    "day",
    "cohort",
    "horizon",
    "result",
  ],
};
