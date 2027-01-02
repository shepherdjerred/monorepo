import type { ReactNode } from "react";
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
  type OverviewWeekResponse,
} from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { useApiQuery } from "@shepherdjerred/storm-stats/web/api.ts";
import { formatInt } from "@shepherdjerred/storm-stats/web/format.ts";
import { EventPanels } from "./event-panel.tsx";
import { Lately } from "./lately.tsx";
import { Firsts, Leaders } from "./records.tsx";
import { FindPlayer, OnlineNow, ServerFacts } from "./sidebar.tsx";
import { Spotlight } from "./spotlight.tsx";
import "./overview.css";

function WeekNumbers({ data }: { readonly data: OverviewWeekResponse }) {
  if (data.players === 0) return null;
  return (
    <Panel variant="minor" title="The last 7 days">
      <p className="overviewWeek">
        <span>
          <b>{formatInt(data.players)}</b> players
        </span>
        <span>
          <b>{formatInt(data.newPlayers)}</b> new{" "}
          {data.newPlayers === 1 ? "face" : "faces"}
        </span>
        <span>
          <b>{formatInt(data.hours)}</b> hours played
        </span>
      </p>
    </Panel>
  );
}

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
  return (
    <>
      <PageHeader title="Overview" />
      <div className="overviewLayout">
        <div className="overviewMain">
          <QueryRegion query={week} label="Loading this week">
            {(data) => <WeekNumbers data={data} />}
          </QueryRegion>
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
