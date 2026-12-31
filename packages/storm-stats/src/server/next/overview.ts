import {
  OVERVIEW_EVENT_API_PATH,
  OVERVIEW_FIRSTS_API_PATH,
  OVERVIEW_LATELY_API_PATH,
  OVERVIEW_LEADERS_API_PATH,
  OVERVIEW_NOW_API_PATH,
  OVERVIEW_SPOTLIGHT_API_PATH,
  OVERVIEW_WEEK_API_PATH,
} from "@shepherdjerred/storm-stats/shared/next/overview.ts";
import { HIGHLIGHTS_API_PATH } from "@shepherdjerred/storm-stats/shared/next/overview-highlights.ts";
import { loadHighlights } from "@shepherdjerred/storm-stats/server/queries/overview/highlights/highlights.ts";
import { loadOverviewEvent } from "@shepherdjerred/storm-stats/server/queries/overview/event.ts";
import { loadOverviewFirsts } from "@shepherdjerred/storm-stats/server/queries/overview/firsts.ts";
import { loadOverviewLately } from "@shepherdjerred/storm-stats/server/queries/overview/lately.ts";
import { loadOverviewLeaders } from "@shepherdjerred/storm-stats/server/queries/overview/leaders.ts";
import { loadOverviewNow } from "@shepherdjerred/storm-stats/server/queries/overview/now.ts";
import { loadOverviewSpotlight } from "@shepherdjerred/storm-stats/server/queries/overview/spotlight.ts";
import { loadOverviewWeek } from "@shepherdjerred/storm-stats/server/queries/overview/week.ts";
import type { NextRead } from "./read.ts";

export const overviewReads: readonly NextRead[] = [
  {
    path: HIGHLIGHTS_API_PATH,
    read: ({ db, now }) => ({ status: 200, body: loadHighlights(db, now) }),
  },
  {
    path: OVERVIEW_NOW_API_PATH,
    live: true,
    read: ({ db, now }) => ({ status: 200, body: loadOverviewNow(db, now) }),
  },
  {
    path: OVERVIEW_WEEK_API_PATH,
    read: ({ db, now }) => ({ status: 200, body: loadOverviewWeek(db, now) }),
  },
  {
    path: OVERVIEW_EVENT_API_PATH,
    read: ({ db, now }) => ({ status: 200, body: loadOverviewEvent(db, now) }),
  },
  {
    path: OVERVIEW_SPOTLIGHT_API_PATH,
    read: ({ db, now }) => ({
      status: 200,
      body: loadOverviewSpotlight(db, now),
    }),
  },
  {
    path: OVERVIEW_FIRSTS_API_PATH,
    read: ({ db }) => ({ status: 200, body: loadOverviewFirsts(db) }),
  },
  {
    path: OVERVIEW_LEADERS_API_PATH,
    read: ({ db }) => ({ status: 200, body: loadOverviewLeaders(db) }),
  },
  {
    path: OVERVIEW_LATELY_API_PATH,
    read: ({ db, now }) => ({ status: 200, body: loadOverviewLately(db, now) }),
  },
];
