import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import "./leaderboards.css";

export function LeaderboardsPage() {
  return (
    <>
      <PageHeader title="Leaderboards" />
      <NotBuiltYet title="Leaderboards" />
    </>
  );
}
