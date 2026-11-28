import {
  createBrowserRouter,
  Navigate,
  redirect,
  type RouteObject,
} from "react-router";
import { SCOUT_GUILD_PAGES } from "@scout-for-lol/data";
import { Login } from "#src/routes/login.tsx";
import { AccountSettings } from "#src/routes/settings.tsx";
import { HomeLanding } from "#src/routes/home-landing.tsx";
import { ManageServers } from "#src/routes/manage-servers.tsx";
import { GuildSubscriptions } from "#src/routes/guild/guild-subscriptions.tsx";
import { GuildAudit } from "#src/routes/guild/guild-audit.tsx";
import { GuildAccess } from "#src/routes/guild/guild-access.tsx";
import { CustomsHistory } from "#src/routes/customs-history.tsx";
import {
  GuildPermissionsGate,
  GuildSectionIndex,
  GuildWorkspace,
} from "#src/routes/guild/guild-workspace.tsx";
import { PlayerList } from "#src/routes/players/player-list.tsx";
import { PlayerDetail } from "#src/routes/players/player-detail.tsx";
import { CompetitionList } from "#src/routes/competitions/competition-list.tsx";
import { CompetitionDetail } from "#src/routes/competitions/competition-detail.tsx";
import { CompetitionForm } from "#src/routes/competitions/competition-form.tsx";
import { ReportList } from "#src/routes/reports/report-list.tsx";
import { ReportDetail } from "#src/routes/reports/report-detail.tsx";
import { ReportForm } from "#src/routes/reports/report-form.tsx";
import { ReportHelp } from "#src/routes/reports/report-help.tsx";
import { Explore } from "#src/routes/explore.tsx";
import { ExploreShared } from "#src/routes/explore-shared.tsx";
import { ConsumerPlayerSearch } from "#src/routes/consumer/consumer-player-search.tsx";
import { ConsumerPlayerProfile } from "#src/routes/consumer/consumer-player-profile.tsx";
import { ConsumerChampion } from "#src/routes/consumer/consumer-champion.tsx";
import { ConsumerCompare } from "#src/routes/consumer/consumer-compare.tsx";
import { ConsumerMatchup } from "#src/routes/consumer/consumer-matchup.tsx";
import { ConsumerLive } from "#src/routes/consumer/consumer-live.tsx";
import { ConsumerLiveGame } from "#src/routes/consumer/consumer-live-game.tsx";
import { ConsumerServer } from "#src/routes/consumer/consumer-server.tsx";
import { ConsumerChampions } from "#src/routes/consumer/consumer-champions.tsx";
import { ConsumerMatch } from "#src/routes/consumer/consumer-match.tsx";
import { ExploreMatch } from "#src/routes/explore-match.tsx";
import {
  ConsumerGuildWorkspace,
  ConsumerWorkspace,
} from "#src/routes/consumer/consumer-workspace.tsx";
import { DaresWorkspace } from "#src/routes/dares/dares-workspace.tsx";
import { Dares } from "#src/routes/dares/dares.tsx";
import { DaresSettings } from "#src/routes/dares/dares-settings.tsx";
import { OnboardingWizard } from "#src/routes/onboarding-wizard.tsx";
import { InstallLanding } from "#src/routes/install-landing.tsx";
import { OperationsMatches } from "#src/routes/operations/operations-matches.tsx";
import { OperationsInbox } from "#src/routes/operations/operations-inbox.tsx";
import { Feedback } from "#src/routes/feedback.tsx";
import { OperationsWorkspace } from "#src/routes/operations/operations-workspace.tsx";
import { RequireSession } from "#src/routes/require-session.tsx";
import { RootLayout } from "#src/routes/root-layout.tsx";
import { HallOfFame, HallPicker } from "#src/routes/hall-of-fame.tsx";
import { HallSettings } from "#src/routes/hall-settings.tsx";
import { ChallengeCatalog } from "#src/routes/challenges/challenge-catalog.tsx";
import { ChallengeTemplate } from "#src/routes/challenges/challenge-template.tsx";
import { ChallengeDraft } from "#src/routes/challenges/challenge-draft.tsx";
import { ChallengeRun } from "#src/routes/challenges/challenge-run.tsx";
import { ConsumerClash } from "#src/routes/consumer/consumer-clash.tsx";
import { DuelOverview } from "#src/routes/competitions/duel-overview.tsx";
import { DuelEvent } from "#src/routes/competitions/duel-event.tsx";
import { DuelSeries } from "#src/routes/competitions/duel-series.tsx";
import { DuelStandings } from "#src/routes/competitions/duel-standings.tsx";
import { DuelHeadToHead } from "#src/routes/competitions/duel-head-to-head.tsx";
import { RouteErrorPanel } from "#src/components/chrome/route-error-panel.tsx";
import { ScoutClientPairing } from "#src/routes/scout-client-pairing.tsx";
import { ScoutClientHistory } from "#src/routes/scout-client/scout-client-history.tsx";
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
                element: <ConsumerPlayerSearch />,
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
          { path: "manage", element: <ManageServers /> },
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
