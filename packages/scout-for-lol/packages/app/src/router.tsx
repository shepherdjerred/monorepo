import {
  createBrowserRouter,
  Navigate,
  redirect,
  type RouteObject,
} from "react-router";
import { SCOUT_GUILD_PAGES } from "@scout-for-lol/data";
import { Login } from "#src/routes/login.tsx";
import { RequireSession } from "#src/routes/require-session.tsx";
import { RootLayout } from "#src/routes/root-layout.tsx";
import {
  AccountSettings,
  ChallengeCatalog,
  ChallengeDraft,
  ChallengeRun,
  ChallengeTemplate,
  CompetitionDetail,
  CompetitionForm,
  CompetitionList,
  ConsumerChampion,
  ConsumerChampions,
  ConsumerClash,
  ConsumerCompare,
  ConsumerGuildWorkspace,
  ConsumerLive,
  ConsumerLiveGame,
  ConsumerMatch,
  ConsumerMatchup,
  ConsumerPlayerProfile,
  ConsumerPlayers,
  ConsumerServer,
  ConsumerWorkspace,
  CustomsHistory,
  Dares,
  DaresSettings,
  DaresWorkspace,
  DuelEvent,
  DuelHeadToHead,
  DuelOverview,
  DuelSeries,
  DuelStandings,
  Explore,
  ExploreMatch,
  ExploreShared,
  Feedback,
  GuildAccess,
  GuildAudit,
  GuildPermissionsGate,
  GuildSectionIndex,
  GuildSubscriptions,
  GuildWorkspace,
  HallOfFame,
  HallPicker,
  HallSettings,
  HomeLanding,
  InstallLanding,
  OnboardingWizard,
  OperationsInbox,
  OperationsMatches,
  OperationsWorkspace,
  PlayerDetail,
  PlayerList,
  ReportDetail,
  ReportForm,
  ReportHelp,
  ReportList,
  ScoutClientHistory,
  ScoutClientPairing,
} from "#src/routes/lazy-routes.ts";
import { mineRoutes } from "#src/routes/mine-routes.tsx";
import { RouteErrorPanel } from "#src/components/chrome/route-error-panel.tsx";
import { GUILD_ACTION_ROUTE_PERMISSIONS } from "#src/lib/player/guild-route-permissions.ts";
import {
  accessLoader,
  auditLoader,
  competitionDetailLoader,
  daresLoader,
  competitionsLoader,
  consumerCompareLoader,
  consumerLiveGameLoader,
  consumerLiveLoader,
  consumerMatchLoader,
  consumerChampionLoader,
  consumerChampionsLoader,
  consumerMatchupLoader,
  homeLoader,
  consumerPlayerLoader,
  consumerServerLoader,
  consumerPlayersLoader,
  exploreLoader,
  guildLoader,
  operationsLoader,
  playerDetailLoader,
  playersLoader,
  reportDetailLoader,
  reportsLoader,
  requireSessionLoader,
  subscriptionsLoader,
} from "#src/lib/routes/route-loaders.ts";

// Each `/g/:guildId` child carries its own errorElement so a section failure
// renders inside GuildWorkspace's outlet — the workspace nav chrome survives.
const guildChildren: RouteObject[] = [
  {
    index: true,
    element: <GuildSectionIndex />,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: SCOUT_GUILD_PAGES.subscriptions,
    element: <GuildSubscriptions />,
    loader: subscriptionsLoader,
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
  {
    path: SCOUT_GUILD_PAGES.competitions,
    element: <CompetitionList />,
    loader: competitionsLoader,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: "competitions/new",
    element: (
      <GuildPermissionsGate
        permissions={GUILD_ACTION_ROUTE_PERMISSIONS.competitionCreate}
      >
        <CompetitionForm />
      </GuildPermissionsGate>
    ),
    errorElement: <RouteErrorPanel />,
  },
  {
    path: "competitions/:competitionId",
    element: <CompetitionDetail />,
    loader: competitionDetailLoader,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: "competitions/:competitionId/edit",
    element: (
      <GuildPermissionsGate
        permissions={GUILD_ACTION_ROUTE_PERMISSIONS.competitionEdit}
      >
        <CompetitionForm />
      </GuildPermissionsGate>
    ),
    errorElement: <RouteErrorPanel />,
  },
  {
    path: SCOUT_GUILD_PAGES.reports,
    element: <ReportList />,
    loader: reportsLoader,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: "reports/help",
    element: <ReportHelp />,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: "reports/new",
    element: (
      <GuildPermissionsGate
        permissions={GUILD_ACTION_ROUTE_PERMISSIONS.reportCreate}
      >
        <ReportForm />
      </GuildPermissionsGate>
    ),
    errorElement: <RouteErrorPanel />,
  },
  {
    path: "reports/:reportId",
    element: <ReportDetail />,
    loader: reportDetailLoader,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: "reports/:reportId/edit",
    element: (
      <GuildPermissionsGate
        permissions={GUILD_ACTION_ROUTE_PERMISSIONS.reportEdit}
      >
        <ReportForm />
      </GuildPermissionsGate>
    ),
    errorElement: <RouteErrorPanel />,
  },
  {
    path: SCOUT_GUILD_PAGES.customs,
    element: <CustomsHistory />,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: SCOUT_GUILD_PAGES.hallOfFame,
    element: (
      <GuildPermissionsGate
        permissions={GUILD_ACTION_ROUTE_PERMISSIONS.hallSettings}
      >
        <HallSettings />
      </GuildPermissionsGate>
    ),
    errorElement: <RouteErrorPanel />,
  },
  {
    path: SCOUT_GUILD_PAGES.audit,
    element: <GuildAudit />,
    loader: auditLoader,
    errorElement: <RouteErrorPanel />,
  },
  {
    path: SCOUT_GUILD_PAGES.access,
    element: <GuildAccess />,
    loader: accessLoader,
    errorElement: <RouteErrorPanel />,
  },
];

export const routes: RouteObject[] = [
  {
    element: <RootLayout />,
    children: [
      { path: "login", element: <Login /> },
      // A share link must work for someone with no Scout account, so this
      // sits outside RequireSession alongside /login.
      { path: "explore/s/:shareToken", element: <ExploreShared /> },
      {
        element: <RequireSession />,
        loader: requireSessionLoader,
        errorElement: <RouteErrorPanel />,
        children: [
          {
            path: "feedback",
            element: <Feedback />,
            errorElement: <RouteErrorPanel />,
          },
          {
            index: true,
            element: <HomeLanding />,
            loader: homeLoader,
            errorElement: <RouteErrorPanel />,
          },
          {
            element: <ConsumerWorkspace />,
            children: [
              {
                path: "explore/matches/:matchId",
                element: <ExploreMatch />,
                loader: exploreLoader,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "explore/:conversationId?",
                element: <Explore />,
                loader: exploreLoader,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "players",
                element: <ConsumerPlayers />,
                loader: consumerPlayersLoader,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "players/:playerId",
                element: <ConsumerPlayerProfile />,
                loader: consumerPlayerLoader,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "players/:playerId/matches/:matchId",
                element: <ConsumerMatch />,
                loader: consumerMatchLoader,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "compare/:leftPlayerId/:rightPlayerId",
                element: <ConsumerCompare />,
                loader: consumerCompareLoader,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "live",
                element: <ConsumerLive />,
                loader: consumerLiveLoader,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "live/:riotMatchId",
                element: <ConsumerLiveGame />,
                loader: consumerLiveGameLoader,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "servers/:guildId",
                element: <ConsumerServer />,
                loader: consumerServerLoader,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "champions",
                element: <ConsumerChampions />,
                loader: consumerChampionsLoader,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "champions/:championId/:lane/vs/:opponentChampionId",
                element: <ConsumerMatchup />,
                loader: consumerMatchupLoader,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "champions/:championId",
                element: <ConsumerChampion />,
                loader: consumerChampionLoader,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "halls",
                element: <HallPicker />,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "halls/:guildId",
                element: <ConsumerGuildWorkspace />,
                errorElement: <RouteErrorPanel />,
                children: [
                  {
                    index: true,
                    element: <HallOfFame />,
                    errorElement: <RouteErrorPanel />,
                  },
                ],
              },
              {
                path: "challenges",
                element: <ChallengeCatalog />,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "clash",
                element: <ConsumerClash />,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "challenges/drafts/:draftId",
                element: <ChallengeDraft />,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "challenges/:templateId",
                element: <ChallengeTemplate />,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "challenge-runs/:runId",
                element: <ChallengeRun />,
                errorElement: <RouteErrorPanel />,
              },
              {
                path: "duels/:guildId",
                element: <ConsumerGuildWorkspace />,
                errorElement: <RouteErrorPanel />,
                children: [
                  {
                    index: true,
                    element: <DuelOverview />,
                    errorElement: <RouteErrorPanel />,
                  },
                  {
                    path: "events/:eventId",
                    element: <DuelEvent />,
                    errorElement: <RouteErrorPanel />,
                  },
                  {
                    path: "events/:eventId/standings",
                    element: <DuelStandings />,
                    errorElement: <RouteErrorPanel />,
                  },
                  {
                    path: "series/:seriesId",
                    element: <DuelSeries />,
                    errorElement: <RouteErrorPanel />,
                  },
                  {
                    path: "head-to-head",
                    element: <DuelHeadToHead />,
                    errorElement: <RouteErrorPanel />,
                  },
                ],
              },
              {
                path: "dares",
                element: <DaresWorkspace />,
                loader: daresLoader,
                children: [
                  { path: ":dareId?", element: <Dares /> },
                  { path: "settings", element: <DaresSettings /> },
                ],
              },
            ],
          },
          ...mineRoutes,
          {
            path: "settings",
            element: <AccountSettings />,
            errorElement: <RouteErrorPanel />,
          },
          { path: "welcome", element: <OnboardingWizard /> },
          { path: "installed", element: <InstallLanding /> },
          {
            path: "scout-client/pair/:pairingId",
            element: <ScoutClientPairing />,
            errorElement: <RouteErrorPanel />,
          },
          {
            path: "scout-client/history",
            element: <ScoutClientHistory />,
            errorElement: <RouteErrorPanel />,
          },
          {
            path: "operations/inbox",
            element: <OperationsInbox />,
            errorElement: <RouteErrorPanel />,
          },
          {
            // The operator surface. `OperationsWorkspace` is the gate and the
            // gate is the server: its probe is an operations procedure, so the
            // allowlist decides this route the same way it decides every call
            // made beneath it. The rollout flag can only remove the surface.
            path: "operations",
            element: <OperationsWorkspace />,
            loader: operationsLoader,
            errorElement: <RouteErrorPanel />,
            children: [
              { index: true, element: <Navigate to="matches" replace /> },
              {
                path: "matches",
                element: <OperationsMatches />,
                errorElement: <RouteErrorPanel />,
              },
            ],
          },
          {
            path: "g/:guildId",
            element: <GuildWorkspace />,
            loader: guildLoader,
            children: guildChildren,
          },
        ],
      },
      { path: "*", loader: () => redirect("/") },
    ],
  },
];

/**
 * Build the browser router. Deferred behind a function (not a module-level
 * `const`) so importing {@link routes} for `matchRoutes` unit tests doesn't
 * trigger `createBrowserRouter`, which touches `document` and would crash in a
 * non-DOM test environment. Called once from the app entry point.
 */
export function createAppRouter() {
  return createBrowserRouter(routes, { basename: "/app" });
}
