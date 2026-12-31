import type { ReactNode } from "react";
import {
  SideNavLayout,
  sectionGroup,
  type SideGroup,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { WORLD_IDS } from "@shepherdjerred/storm-stats/shared/next/worlds.ts";
import { WORLD_PICTURES, worldHref, worldName } from "./names.ts";
import { worldsSections } from "./sections.ts";
import "./worlds.css";

const worlds: SideGroup = {
  label: "Worlds",
  links: WORLD_IDS.map((id) => ({
    href: worldHref(id),
    label: worldName(id),
    picture: WORLD_PICTURES[id],
  })),
};

const [everything] = sectionGroup("/worlds", []).links;

/** A Worlds page beside the list of every world. */
export function WorldsLayout({
  header,
  children,
}: {
  readonly header: ReactNode;
  readonly children: ReactNode;
}) {
  const [, ...sections] = sectionGroup("/worlds", worldsSections).links;
  return (
    <SideNavLayout
      title="Worlds"
      header={header}
      groups={[
        { links: everything === undefined ? [] : [everything] },
        worlds,
        { label: "Across worlds", links: sections },
      ]}
    >
      {children}
    </SideNavLayout>
  );
}
