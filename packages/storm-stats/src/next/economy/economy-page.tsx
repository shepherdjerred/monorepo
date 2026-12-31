import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import {
  SideNavLayout,
  sectionGroup,
  useCurrentSection,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { economySections } from "./sections.ts";
import "./economy.css";

export function EconomyPage() {
  const section = useCurrentSection(economySections);
  return (
    <>
      <PageHeader title="Economy" />
      <SideNavLayout
        title="Economy"
        groups={[sectionGroup("/economy", economySections)]}
      >
        <NotBuiltYet title={section?.label ?? "Everything"} />
      </SideNavLayout>
    </>
  );
}
