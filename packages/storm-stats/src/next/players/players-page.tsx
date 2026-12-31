import { Loaded } from "@shepherdjerred/loaded";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { Directory } from "./directory.tsx";
import { RecentSessions } from "./recent-sessions.tsx";
import {
  SummaryPanels,
  SummaryTiles,
  useDirectorySummary,
} from "./summary.tsx";
import { YourPage } from "./your-page.tsx";
import "./players.css";

export function PlayersPage() {
  const summary = useDirectorySummary();
  const data = Loaded.getOrElse(summary.state, undefined);
  return (
    <div className="playersLayout">
      <div className="playersHead">
        <PageHeader />
        {/* The list below still works if these numbers don't load. */}
        <QueryRegion query={summary} label="Loading totals">
          {(totals) => <SummaryTiles data={totals} />}
        </QueryRegion>
      </div>
      <div className="playersMain">
        <Directory />
        <RecentSessions />
      </div>
      <aside className="playersSide">
        {data === undefined ? null : <SummaryPanels data={data} />}
        <YourPage />
      </aside>
    </div>
  );
}
