import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import {
  SideNavLayout,
  sectionGroup,
  useCurrentSection,
} from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { serverSections } from "./sections.ts";
import "./server.css";

export function ServerPage() {
  const section = useCurrentSection(serverSections);
  return (
    <>
      <PageHeader title="Server and trends" />
      <SideNavLayout
        title="Server and trends"
        groups={[sectionGroup("/server", serverSections)]}
      >
        <NotBuiltYet title={section?.label ?? "Everything"} />
      </SideNavLayout>
    </>
  );
}
