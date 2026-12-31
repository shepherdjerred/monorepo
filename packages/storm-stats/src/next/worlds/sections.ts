import { itemPictureFile } from "@shepherdjerred/storm-theme/art";
import type { PageSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";

/** Sections of the Worlds page. Old addresses redirect to some of them. */
export const worldsSections = [
  {
    id: "travel",
    label: "Travel",
    picture: itemPictureFile("ender_pearl"),
  },
] as const satisfies readonly PageSection[];
