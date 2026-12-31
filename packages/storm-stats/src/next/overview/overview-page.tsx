import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import "./overview.css";

export function OverviewPage() {
  return (
    <>
      <PageHeader title="Overview" />
      <NotBuiltYet title="Overview" />
    </>
  );
}
