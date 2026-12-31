import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import "./items.css";

export function ItemsPage() {
  return (
    <>
      <PageHeader title="Item prices" />
      <NotBuiltYet title="Item prices" />
    </>
  );
}
