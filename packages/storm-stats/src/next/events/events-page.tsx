import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { useCurrentSection } from "@shepherdjerred/storm-stats/next/ui/page-sections.tsx";
import { eventsSections } from "./sections.ts";
import "./events.css";

/** The section bar lists this page's sections, so it has no list of its own. */
export function EventsPage() {
  const section = useCurrentSection(eventsSections);
  return (
    <>
      <PageHeader title="Events" />
      <NotBuiltYet title={section?.label ?? "On now"} />
    </>
  );
}
