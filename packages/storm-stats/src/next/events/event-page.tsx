import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import "./events.css";

export function EventPage() {
  return (
    <>
      <PageHeader />
      <NotBuiltYet title="Results" />
    </>
  );
}
