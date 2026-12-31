import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import "./towns.css";

export function TownsPage() {
  return (
    <>
      <PageHeader title="Towns" />
      <NotBuiltYet title="Towns" />
    </>
  );
}
