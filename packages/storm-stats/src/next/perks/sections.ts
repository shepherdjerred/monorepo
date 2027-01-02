import { iconFile, itemPictureFile } from "@shepherdjerred/storm-theme/art";
import type { PageSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";

/** Sections of the Perks page. Old addresses redirect to some of them. */
export const perksSections = [
  { id: "in-use", label: "In use", picture: itemPictureFile("clock") },
  { id: "stargates", label: "Stargates", picture: iconFile("stargate") },
] as const satisfies readonly PageSection[];
