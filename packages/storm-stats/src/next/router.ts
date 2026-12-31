import { createRouter, type RouterHistory } from "@tanstack/react-router";
import { parseSearch, stringifySearch } from "./search.ts";
import { adventureRoute } from "./routes/adventure.ts";
import { economyRoute } from "./routes/economy.ts";
import { eventRoute, eventsRoute } from "./routes/events.ts";
import { gamesRoute } from "./routes/games.ts";
import { itemRoute, itemsRoute } from "./routes/items.ts";
import { leaderboardsRoute } from "./routes/leaderboards.ts";
import { overviewRoute } from "./routes/overview.ts";
import { perkRoute, perksRoute } from "./routes/perks.ts";
import { playerRoute, playersRoute } from "./routes/players.ts";
import { rootRoute } from "./routes/root.ts";
import { serverRoute } from "./routes/server.ts";
import {
  staffBouncesRoute,
  staffNetworkRoute,
  staffQueryRoute,
} from "./routes/staff.ts";
import { townRoute, townsRoute } from "./routes/towns.ts";
import { worldRoute, worldsRoute } from "./routes/worlds.ts";

const routeTree = rootRoute.addChildren([
  overviewRoute,
  eventsRoute,
  eventRoute,
  perksRoute,
  perkRoute,
  townsRoute,
  townRoute,
  economyRoute,
  itemsRoute,
  itemRoute,
  playersRoute,
  playerRoute,
  leaderboardsRoute,
  adventureRoute,
  worldsRoute,
  worldRoute,
  gamesRoute,
  serverRoute,
  staffNetworkRoute,
  staffBouncesRoute,
  staffQueryRoute,
]);

export function createStatsRouter(history?: RouterHistory) {
  return createRouter({
    routeTree,
    parseSearch,
    stringifySearch,
    // The server matches addresses exactly, and answers 404 for the rest.
    caseSensitive: true,
    scrollRestoration: true,
    ...(history === undefined ? {} : { history }),
  });
}
