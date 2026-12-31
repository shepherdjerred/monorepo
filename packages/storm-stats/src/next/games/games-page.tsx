import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import {
  SideNavLayout,
  sectionGroup,
  useCurrentSection,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { gamesSections } from "./sections.ts";
import "./games.css";

export function GamesPage() {
  const section = useCurrentSection(gamesSections);
  return (
    <>
      <PageHeader title="Games" />
      <SideNavLayout
        title="Games"
        groups={[sectionGroup("/games", gamesSections)]}
      >
        <NotBuiltYet title={section?.label ?? "Everything"} />
      </SideNavLayout>
    </>
  );
}
