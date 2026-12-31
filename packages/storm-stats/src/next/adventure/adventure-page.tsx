import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import {
  SideNavLayout,
  sectionGroup,
  useCurrentSection,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { adventureSections } from "./sections.ts";
import "./adventure.css";

export function AdventurePage() {
  const section = useCurrentSection(adventureSections);
  return (
    <>
      <PageHeader title="Adventure" />
      <SideNavLayout
        title="Adventure"
        groups={[sectionGroup("/adventure", adventureSections)]}
      >
        <NotBuiltYet title={section?.label ?? "Everything"} />
      </SideNavLayout>
    </>
  );
}
