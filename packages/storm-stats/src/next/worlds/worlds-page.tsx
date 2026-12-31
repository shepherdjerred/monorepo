import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import {
  SideNavLayout,
  sectionGroup,
  useCurrentSection,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { worldsSections } from "./sections.ts";
import "./worlds.css";

export function WorldsPage() {
  const section = useCurrentSection(worldsSections);
  return (
    <>
      <PageHeader title="Worlds" />
      <SideNavLayout
        title="Worlds"
        groups={[sectionGroup("/worlds", worldsSections)]}
      >
        <NotBuiltYet title={section?.label ?? "Everything"} />
      </SideNavLayout>
    </>
  );
}
