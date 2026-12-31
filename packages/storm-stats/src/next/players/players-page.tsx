import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import "./players.css";

export function PlayersPage() {
  return (
    <>
      <PageHeader title="Players" />
      <NotBuiltYet title="Players" />
    </>
  );
}
