import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import {
  SideNavLayout,
  sectionGroup,
  useCurrentSection,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { perksSections } from "./sections.ts";
import "./perks.css";

export function PerksPage() {
  const section = useCurrentSection(perksSections);
  return (
    <>
      <PageHeader title="Perks" />
      <SideNavLayout
        title="Perks"
        groups={[sectionGroup("/perks", perksSections)]}
      >
        <NotBuiltYet title={section?.label ?? "Everything"} />
      </SideNavLayout>
    </>
  );
}
