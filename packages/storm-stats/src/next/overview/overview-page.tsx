import type { ReactNode } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { Panel } from "@shepherdjerred/storm-theme/react";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import {
  OVERVIEW_EVENT_API_PATH,
  OVERVIEW_FIRSTS_API_PATH,
  OVERVIEW_LATELY_API_PATH,
  OVERVIEW_LEADERS_API_PATH,
  OVERVIEW_NOW_API_PATH,
  OVERVIEW_SPOTLIGHT_API_PATH,
  OVERVIEW_WEEK_API_PATH,
  OverviewEventResponseSchema,
  OverviewFirstsResponseSchema,
  OverviewLatelyResponseSchema,
  OverviewLeadersResponseSchema,
  OverviewNowResponseSchema,
  OverviewSpotlightResponseSchema,
  OverviewWeekResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import {
  HIGHLIGHTS_API_PATH,
  HighlightsResponseSchema,
} from "@shepherdjerred/storm-stats/shared/next/overview-highlights.ts";
import { EventPanels } from "./event-panel.tsx";
import { Highlights, WeekNumbers } from "./highlights.tsx";
import { Lately } from "./lately.tsx";
import { Firsts, Leaders } from "./records.tsx";
import { FindPlayer, OnlineNow, ServerFacts } from "./sidebar.tsx";
import { Spotlight } from "./spotlight.tsx";
import "./overview.css";

export function OverviewPage(): ReactNode {
  const now = useApiQuery(OVERVIEW_NOW_API_PATH, OverviewNowResponseSchema);
  const week = useApiQuery(OVERVIEW_WEEK_API_PATH, OverviewWeekResponseSchema);
  const event = useApiQuery(
    OVERVIEW_EVENT_API_PATH,
    OverviewEventResponseSchema,
  );
  const spotlight = useApiQuery(
    OVERVIEW_SPOTLIGHT_API_PATH,
    OverviewSpotlightResponseSchema,
  );
  const firsts = useApiQuery(
    OVERVIEW_FIRSTS_API_PATH,
    OverviewFirstsResponseSchema,
  );
  const leaders = useApiQuery(
    OVERVIEW_LEADERS_API_PATH,
    OverviewLeadersResponseSchema,
  );
  const lately = useApiQuery(
    OVERVIEW_LATELY_API_PATH,
    OverviewLatelyResponseSchema,
  );
  const highlights = useApiQuery(HIGHLIGHTS_API_PATH, HighlightsResponseSchema);
  const told = Loaded.getOrElse(highlights.state, undefined)?.highlights.length;
  const weekNumbers = Loaded.getOrElse(week.state, undefined);
  // The highlights head the page. Without any, the usual title panel does.
  const headed = told !== undefined && told > 0;
  return (
    <>
      {headed || highlights.state.status === "loading" ? (
        <h1 className="stormVisuallyHidden">Overview</h1>
      ) : (
        <PageHeader title="Overview" />
      )}
      <div className="overviewLayout">
        <div className="overviewMain">
          <QueryRegion query={highlights} label="Loading highlights">
            {(data) => <Highlights data={data} week={weekNumbers} />}
          </QueryRegion>
          {/* Beside the highlights the numbers need no panel, but a failure does. */}
          {headed && week.state.status !== "error" ? null : (
            <QueryRegion query={week} label="Loading the last 7 days">
              {(data) =>
                headed || data.players === 0 ? null : (
                  <Panel variant="minor" title="The last 7 days">
                    <p className="overviewWeek">
                      <WeekNumbers data={data} />
                    </p>
                  </Panel>
                )
              }
            </QueryRegion>
          )}
          <QueryRegion query={event} label="Loading events">
            {(data) => <EventPanels data={data} />}
          </QueryRegion>
          <QueryRegion query={spotlight} label="Loading perks and towns">
            {(data) => <Spotlight data={data} />}
          </QueryRegion>
          <QueryRegion query={firsts} label="Loading server firsts">
            {(data) => <Firsts data={data} />}
          </QueryRegion>
          <QueryRegion query={leaders} label="Loading top players">
            {(data) => <Leaders data={data} />}
          </QueryRegion>
          <QueryRegion query={lately} label="Loading the latest news">
            {(data) => <Lately data={data} />}
          </QueryRegion>
        </div>
        <aside className="overviewSide" aria-label="Server now">
          <QueryRegion query={now} label="Loading who's online">
            {(data) => <OnlineNow data={data} />}
          </QueryRegion>
          <FindPlayer />
          <QueryRegion query={now} label="Loading the server">
            {(data) => <ServerFacts data={data} />}
          </QueryRegion>
        </aside>
      </div>
    </>
  );
}
