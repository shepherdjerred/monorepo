import { Navigate, type RouteObject } from "react-router";
import { SCOUT_GUILD_PAGES } from "@scout-for-lol/data";
import { RouteErrorPanel } from "#src/components/chrome/route-error-panel.tsx";
import {
  playerDetailLoader,
  playersLoader,
  subscriptionsLoader,
} from "#src/lib/routes/route-loaders.ts";
import {
  GuildAddPlayer,
  GuildChannel,
  GuildOverview,
  GuildPermissionsGate,
  PlayerDetail,
  PlayerList,
} from "#src/routes/lazy-routes.ts";

/** A server's management page, its channels and its players. */
export const guildManagementRoutes: RouteObject[] = [
  {
    path: SCOUT_GUILD_PAGES.subscriptions,
    element: <GuildOverview />,
    loader: subscriptionsLoader,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: "channels/:channelId",
    element: (
      <GuildPermissionsGate
        permissions={[{ resource: "subscriptions", action: "read" }]}
      >
        <GuildChannel />
      </GuildPermissionsGate>
    ),
    loader: subscriptionsLoader,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: "add-player",
    element: (
      <GuildPermissionsGate
        permissions={[{ resource: "subscriptions", action: "create" }]}
      >
        <GuildAddPlayer />
      </GuildPermissionsGate>
    ),
    errorElement: <RouteErrorPanel />,
  },
  {
    path: SCOUT_GUILD_PAGES.players,
    element: <PlayerList />,
    loader: playersLoader,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: "players/:alias",
    element: <PlayerDetail />,
    loader: playerDetailLoader,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: "players/:alias/manage",
    element: <Navigate to="../" replace relative="path" />,
  },
];
