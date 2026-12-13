import type { ReactElement } from "react";
import {
  Outlet,
  createHashHistory,
  createRootRoute,
  createRoute,
  createRouter,
  useParams,
} from "@tanstack/react-router";
import { GameViewPage } from "#client/app/app.tsx";
import { IS_STANDALONE } from "#client/app/standalone-backend.ts";
import { JoinGamePage } from "#client/lobby/join-game-page.tsx";
import { LobbyPage } from "#client/lobby/lobby-page.tsx";

function RootLayout(): ReactElement {
  return <Outlet />;
}

const rootRoute = createRootRoute({
  component: RootLayout,
});

const lobbyRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  component: LobbyPage,
});

const joinRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/join/$inviteCode",
  component: () => <JoinRouteView />,
});

const gameRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/game/$gameId",
  component: () => <GameRouteView />,
});

const routeTree = rootRoute.addChildren([lobbyRoute, joinRoute, gameRoute]);

export const router = createRouter({
  routeTree,
  ...(IS_STANDALONE ? { history: createHashHistory() } : {}),
});

function JoinRouteView(): ReactElement {
  const { inviteCode } = useParams<typeof router, "/join/$inviteCode">({
    from: "/join/$inviteCode",
  });
  return <JoinGamePage inviteCode={inviteCode} />;
}

function GameRouteView(): ReactElement {
  const { gameId } = useParams<typeof router, "/game/$gameId">({
    from: "/game/$gameId",
  });
  return <GameViewPage gameId={gameId} />;
}
