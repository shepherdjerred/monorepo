import type { ReactNode } from "react";
import { iconFile, itemPictureFile } from "@shepherdjerred/storm-theme/art";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import {
  SideNavLayout,
  sectionGroup,
  type SideGroup,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { SKILLS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/skills-catalog.ts";
import { TRACKS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/tracks-catalog.ts";
import { perksSections } from "./sections.ts";
import "./perks.css";

const GROUPS: readonly SideGroup[] = [
  sectionGroup("/perks", perksSections, {
    label: "Everything",
    picture: itemPictureFile("nether_star"),
  }),
  {
    label: "Tracks",
    links: TRACKS_CATALOG.tracks.map(({ id, name }) => ({
      href: `/perks/${id}`,
      label: name,
      picture: iconFile(id),
    })),
  },
  ...SKILLS_CATALOG.categories.map(({ name, skills }) => ({
    label: name,
    links: SKILLS_CATALOG.skills
      .filter(({ id }) => skills.includes(id))
      .map((skill) => ({
        href: `/perks/${skill.id}`,
        label: skill.name,
        picture: iconFile(skill.id),
      })),
  })),
];

/** The Perks pages' title and list of views. */
export function PerksLayout({
  title,
  children,
}: {
  /** Without one, the name from the address. */
  readonly title?: string;
  readonly children: ReactNode;
}) {
  return (
    <SideNavLayout
      title="Perks"
      header={<PageHeader title={title} />}
      groups={GROUPS}
    >
      {children}
    </SideNavLayout>
  );
}
