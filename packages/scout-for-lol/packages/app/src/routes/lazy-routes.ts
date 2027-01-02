import type { ComponentType, ReactNode } from "react";
import type { Permission } from "@scout-for-lol/data";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";

function lazyRoute(
  id: string,
  load: () => Promise<{ default: ComponentType }>,
): ComponentType {
  return queryComponent<Record<string, never>>(`scout:route:${id}`, load);
}

export const AccountSettings = lazyRoute("settings", () =>
  import("#src/routes/settings.tsx").then((m) => ({
    default: m.AccountSettings,
  })),
);
export const HomeLanding = lazyRoute("home-landing", () =>
  import("#src/routes/home-landing.tsx").then((m) => ({
    default: m.HomeLanding,
  })),
);
export const ManageServers = lazyRoute("manage-servers", () =>
  import("#src/routes/manage-servers.tsx").then((m) => ({
    default: m.ManageServers,
  })),
);
export const GuildOverview = lazyRoute("guild-overview", () =>
  import("#src/routes/guild/guild-overview.tsx").then((m) => ({
    default: m.GuildOverview,
  })),
);
export const GuildAddPlayer = lazyRoute("guild-add-player", () =>
  import("#src/routes/guild/guild-add-player.tsx").then((m) => ({
    default: m.GuildAddPlayer,
  })),
);
export const GuildChannel = lazyRoute("guild-channel", () =>
  import("#src/routes/guild/guild-channel.tsx").then((m) => ({
    default: m.GuildChannel,
  })),
);
export const GuildAudit = lazyRoute("guild-audit", () =>
  import("#src/routes/guild/guild-audit.tsx").then((m) => ({
    default: m.GuildAudit,
  })),
);
export const GuildAccess = lazyRoute("guild-access", () =>
  import("#src/routes/guild/guild-access.tsx").then((m) => ({
    default: m.GuildAccess,
  })),
);
export const CustomsHistory = lazyRoute("customs-history", () =>
  import("#src/routes/customs-history.tsx").then((m) => ({
    default: m.CustomsHistory,
  })),
);
export const GuildPermissionsGate = queryComponent<{
  permissions: readonly Permission[];
  children: ReactNode;
}>("scout:route:guild-permissions-gate", () =>
  import("#src/routes/guild/guild-workspace.tsx").then((m) => ({
    default: m.GuildPermissionsGate,
  })),
);
export const GuildSectionIndex = lazyRoute("guild-section-index", () =>
  import("#src/routes/guild/guild-workspace.tsx").then((m) => ({
    default: m.GuildSectionIndex,
  })),
);
export const GuildWorkspace = lazyRoute("guild-workspace", () =>
  import("#src/routes/guild/guild-workspace.tsx").then((m) => ({
    default: m.GuildWorkspace,
  })),
);
export const PlayerList = lazyRoute("player-list", () =>
  import("#src/routes/players/player-list.tsx").then((m) => ({
    default: m.PlayerList,
  })),
);
export const PlayerDetail = lazyRoute("player-detail", () =>
  import("#src/routes/players/player-detail.tsx").then((m) => ({
    default: m.PlayerDetail,
  })),
);
export const CompetitionList = lazyRoute("competition-list", () =>
  import("#src/routes/competitions/competition-list.tsx").then((m) => ({
    default: m.CompetitionList,
  })),
);
export const MyCompetitions = lazyRoute("my-competitions", () =>
  import("#src/routes/competitions/my-competitions.tsx").then((m) => ({
    default: m.MyCompetitions,
  })),
);
export const MyReports = lazyRoute("my-reports", () =>
  import("#src/routes/reports/my-reports.tsx").then((m) => ({
    default: m.MyReports,
  })),
);
export const CompetitionDetail = lazyRoute("competition-detail", () =>
  import("#src/routes/competitions/competition-detail.tsx").then((m) => ({
    default: m.CompetitionDetail,
  })),
);
export const CompetitionForm = lazyRoute("competition-form", () =>
  import("#src/routes/competitions/competition-form.tsx").then((m) => ({
    default: m.CompetitionForm,
  })),
);
export const ReportList = lazyRoute("report-list", () =>
  import("#src/routes/reports/report-list.tsx").then((m) => ({
    default: m.ReportList,
  })),
);
export const ReportDetail = lazyRoute("report-detail", () =>
  import("#src/routes/reports/report-detail.tsx").then((m) => ({
    default: m.ReportDetail,
  })),
);
export const ReportForm = lazyRoute("report-form", () =>
  import("#src/routes/reports/report-form.tsx").then((m) => ({
    default: m.ReportForm,
  })),
);
export const ReportHelp = lazyRoute("report-help", () =>
  import("#src/routes/reports/report-help.tsx").then((m) => ({
    default: m.ReportHelp,
  })),
);
export const Explore = lazyRoute("explore", () =>
  import("#src/routes/explore.tsx").then((m) => ({ default: m.Explore })),
);
export const ExploreShared = lazyRoute("explore-shared", () =>
  import("#src/routes/explore-shared.tsx").then((m) => ({
    default: m.ExploreShared,
  })),
);
export const ConsumerPlayers = lazyRoute("consumer-players", () =>
  import("#src/routes/consumer/consumer-players.tsx").then((m) => ({
    default: m.ConsumerPlayers,
  })),
);
export const ConsumerPlayerProfile = lazyRoute("consumer-player-profile", () =>
  import("#src/routes/consumer/consumer-player-profile.tsx").then((m) => ({
    default: m.ConsumerPlayerProfile,
  })),
);
export const ConsumerChampion = lazyRoute("consumer-champion", () =>
  import("#src/routes/consumer/consumer-champion.tsx").then((m) => ({
    default: m.ConsumerChampion,
  })),
);
export const ConsumerCompare = lazyRoute("consumer-compare", () =>
  import("#src/routes/consumer/consumer-compare.tsx").then((m) => ({
    default: m.ConsumerCompare,
  })),
);
export const ConsumerMatchup = lazyRoute("consumer-matchup", () =>
  import("#src/routes/consumer/consumer-matchup.tsx").then((m) => ({
    default: m.ConsumerMatchup,
  })),
);
export const ConsumerLive = lazyRoute("consumer-live", () =>
  import("#src/routes/consumer/consumer-live.tsx").then((m) => ({
    default: m.ConsumerLive,
  })),
);
export const ConsumerLiveGame = lazyRoute("consumer-live-game", () =>
  import("#src/routes/consumer/consumer-live-game.tsx").then((m) => ({
    default: m.ConsumerLiveGame,
  })),
);
export const ConsumerServer = lazyRoute("consumer-server", () =>
  import("#src/routes/consumer/consumer-server.tsx").then((m) => ({
    default: m.ConsumerServer,
  })),
);
export const ConsumerChampions = lazyRoute("consumer-champions", () =>
  import("#src/routes/consumer/consumer-champions.tsx").then((m) => ({
    default: m.ConsumerChampions,
  })),
);
export const ConsumerMatch = lazyRoute("consumer-match", () =>
  import("#src/routes/consumer/consumer-match.tsx").then((m) => ({
    default: m.ConsumerMatch,
  })),
);
export const ExploreMatch = lazyRoute("explore-match", () =>
  import("#src/routes/explore-match.tsx").then((m) => ({
    default: m.ExploreMatch,
  })),
);
export const ConsumerGuildWorkspace = lazyRoute(
  "consumer-guild-workspace",
  () =>
    import("#src/routes/consumer/consumer-workspace.tsx").then((m) => ({
      default: m.ConsumerGuildWorkspace,
    })),
);
export const ConsumerWorkspace = lazyRoute("consumer-workspace", () =>
  import("#src/routes/consumer/consumer-workspace.tsx").then((m) => ({
    default: m.ConsumerWorkspace,
  })),
);
export const DaresWorkspace = lazyRoute("dares-workspace", () =>
  import("#src/routes/dares/dares-workspace.tsx").then((m) => ({
    default: m.DaresWorkspace,
  })),
);
export const Dares = lazyRoute("dares", () =>
  import("#src/routes/dares/dares.tsx").then((m) => ({ default: m.Dares })),
);
export const DaresSettings = lazyRoute("dares-settings", () =>
  import("#src/routes/dares/dares-settings.tsx").then((m) => ({
    default: m.DaresSettings,
  })),
);
export const OnboardingWizard = lazyRoute("onboarding-wizard", () =>
  import("#src/routes/onboarding-wizard.tsx").then((m) => ({
    default: m.OnboardingWizard,
  })),
);
export const InstallLanding = lazyRoute("install-landing", () =>
  import("#src/routes/install-landing.tsx").then((m) => ({
    default: m.InstallLanding,
  })),
);
export const OperationsMatches = lazyRoute("operations-matches", () =>
  import("#src/routes/operations/operations-matches.tsx").then((m) => ({
    default: m.OperationsMatches,
  })),
);
export const OperationsInbox = lazyRoute("operations-inbox", () =>
  import("#src/routes/operations/operations-inbox-page.tsx").then((m) => ({
    default: m.OperationsInboxPage,
  })),
);
export const Feedback = lazyRoute("feedback", () =>
  import("#src/routes/feedback.tsx").then((m) => ({ default: m.Feedback })),
);
export const OperationsWorkspace = lazyRoute("operations-workspace", () =>
  import("#src/routes/operations/operations-workspace.tsx").then((m) => ({
    default: m.OperationsWorkspace,
  })),
);
export const HallOfFame = lazyRoute("hall-of-fame", () =>
  import("#src/routes/hall-of-fame.tsx").then((m) => ({
    default: m.HallOfFame,
  })),
);
export const HallPicker = lazyRoute("hall-picker", () =>
  import("#src/routes/hall-of-fame.tsx").then((m) => ({
    default: m.HallPicker,
  })),
);
export const HallSettings = lazyRoute("hall-settings", () =>
  import("#src/routes/hall-settings.tsx").then((m) => ({
    default: m.HallSettings,
  })),
);
export const ChallengeCatalog = lazyRoute("challenge-catalog", () =>
  import("#src/routes/challenges/challenge-catalog.tsx").then((m) => ({
    default: m.ChallengeCatalog,
  })),
);
export const ChallengeTemplate = lazyRoute("challenge-template", () =>
  import("#src/routes/challenges/challenge-template.tsx").then((m) => ({
    default: m.ChallengeTemplate,
  })),
);
export const ChallengeDraft = lazyRoute("challenge-draft", () =>
  import("#src/routes/challenges/challenge-draft.tsx").then((m) => ({
    default: m.ChallengeDraft,
  })),
);
export const ChallengeRun = lazyRoute("challenge-run", () =>
  import("#src/routes/challenges/challenge-run.tsx").then((m) => ({
    default: m.ChallengeRun,
  })),
);
export const ConsumerClash = lazyRoute("consumer-clash", () =>
  import("#src/routes/consumer/consumer-clash.tsx").then((m) => ({
    default: m.ConsumerClash,
  })),
);
export const DuelOverview = lazyRoute("duel-overview", () =>
  import("#src/routes/competitions/duel-overview.tsx").then((m) => ({
    default: m.DuelOverview,
  })),
);
export const DuelEvent = lazyRoute("duel-event", () =>
  import("#src/routes/competitions/duel-event.tsx").then((m) => ({
    default: m.DuelEvent,
  })),
);
export const DuelSeries = lazyRoute("duel-series", () =>
  import("#src/routes/competitions/duel-series.tsx").then((m) => ({
    default: m.DuelSeries,
  })),
);
export const DuelStandings = lazyRoute("duel-standings", () =>
  import("#src/routes/competitions/duel-standings.tsx").then((m) => ({
    default: m.DuelStandings,
  })),
);
export const DuelHeadToHead = lazyRoute("duel-head-to-head", () =>
  import("#src/routes/competitions/duel-head-to-head.tsx").then((m) => ({
    default: m.DuelHeadToHead,
  })),
);
export const ScoutClientPairing = lazyRoute("scout-client-pairing", () =>
  import("#src/routes/scout-client-pairing.tsx").then((m) => ({
    default: m.ScoutClientPairing,
  })),
);
export const ScoutClientHistory = lazyRoute("scout-client-history", () =>
  import("#src/routes/scout-client/scout-client-history.tsx").then((m) => ({
    default: m.ScoutClientHistory,
  })),
);
