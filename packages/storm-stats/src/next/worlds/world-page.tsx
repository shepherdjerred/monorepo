import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import "./worlds.css";

export function WorldPage() {
  return (
    <>
      <PageHeader />
      <NotBuiltYet title="World" />
    </>
  );
}
