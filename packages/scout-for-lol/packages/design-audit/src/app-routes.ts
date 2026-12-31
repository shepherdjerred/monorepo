export type AuditSurface = "public" | "docs" | "app";

export type AuditRoute = {
  name: string;
  surface: AuditSurface;
  path: string;
  authenticated: boolean;
  golden: boolean;
};

function envValue(name: string, fallback: string): string {
  return Bun.env[name] ?? fallback;
}

export const YOUR_LIST_ROUTES: readonly AuditRoute[] = [
  "competitions",
  "reports",
].map((list) => ({
  name: `my-${list}`,
  surface: "app",
  path: `/app/${list}`,
  authenticated: true,
  golden: false,
}));

export function appRoutes(): AuditRoute[] {
  const guildId = envValue(
    "SCOUT_DESIGN_AUDIT_GUILD_ID",
    "1337623164146155593",
  );
  const alias = encodeURIComponent(
    envValue("SCOUT_DESIGN_AUDIT_PLAYER_ALIAS", "Scout Classic"),
  );
  const playerId = envValue("SCOUT_DESIGN_AUDIT_PLAYER_ID", "7001");
  const matchId = envValue("SCOUT_DESIGN_AUDIT_MATCH_ID", "NA1_9500000001");
  const arenaMatchId = envValue(
    "SCOUT_DESIGN_AUDIT_ARENA_MATCH_ID",
    "NA1_9500000101",
  );
  const competitionId = envValue("SCOUT_DESIGN_AUDIT_COMPETITION_ID", "1");
  const reportId = envValue("SCOUT_DESIGN_AUDIT_REPORT_ID", "1");
  const liveMatchId = envValue(
    "SCOUT_DESIGN_AUDIT_LIVE_MATCH_ID",
    "NA1_5500000777",
  );
  // The seed's viewer and Marrow, whose games the Compare page reads. A fresh
  // seed numbers its players from 1 (backend design-audit-seed.ts).
  const compareLeftId = envValue("SCOUT_DESIGN_AUDIT_COMPARE_LEFT_ID", "1");
  const compareRightId = envValue("SCOUT_DESIGN_AUDIT_COMPARE_RIGHT_ID", "5");
  const exploreConversationId = envValue(
    "SCOUT_DESIGN_AUDIT_EXPLORE_CONVERSATION_ID",
    "1b4e28ba-2fa1-41d2-883f-0016d3cca427",
  );
  const exploreShareToken = envValue(
    "SCOUT_DESIGN_AUDIT_EXPLORE_SHARE_TOKEN",
    "a".repeat(32),
  );
  const prefix = `/app/g/${guildId}`;

  return [
    {
      name: "login",
      surface: "app",
      path: "/app/login",
      authenticated: false,
      golden: true,
    },
    // The landing page: Home for the fixture viewer, who has consumer access.
    // The marketing site's route is already called "home".
    {
      name: "app-home",
      surface: "app",
      path: "/app/",
      authenticated: true,
      golden: true,
    },
    {
      name: "explore",
      surface: "app",
      path: "/app/explore",
      authenticated: true,
      golden: true,
    },
    {
      name: "explore-conversation",
      surface: "app",
      path: `/app/explore/${exploreConversationId}`,
      authenticated: true,
      golden: false,
    },
    {
      name: "explore-shared",
      surface: "app",
      path: `/app/explore/s/${exploreShareToken}`,
      authenticated: false,
      golden: false,
    },
    {
      name: "welcome",
      surface: "app",
      path: "/app/welcome",
      authenticated: true,
      golden: false,
    },
    {
      name: "installed",
      surface: "app",
      path: "/app/installed",
      authenticated: true,
      golden: false,
    },
    {
      name: "guild",
      surface: "app",
      path: prefix,
      authenticated: true,
      golden: true,
    },
    {
      name: "subscriptions",
      surface: "app",
      path: `${prefix}/subscriptions`,
      authenticated: true,
      golden: false,
    },
    {
      name: "players",
      surface: "app",
      path: `${prefix}/players`,
      authenticated: true,
      golden: true,
    },
    // The design-audit seed's Ahri games, friends and lane results (103).
    {
      name: "app-champions",
      surface: "app",
      path: "/app/champions",
      authenticated: true,
      golden: true,
    },
    {
      name: "app-champion",
      surface: "app",
      path: "/app/champions/103",
      authenticated: true,
      golden: true,
    },
    // The viewer's own player in the design-audit seed: the first Player row of
    // a freshly seeded database. A shared database that other boots have
    // reseeded needs SCOUT_DESIGN_AUDIT_PLAYER_ID.
    {
      name: "consumer-players",
      surface: "app",
      path: "/app/players",
      authenticated: true,
      golden: true,
    },
    {
      name: "consumer-player",
      surface: "app",
      path: `/app/players/${playerId}`,
      authenticated: true,
      golden: true,
    },
    {
      name: "player-detail",
      surface: "app",
      path: `${prefix}/players/${alias}`,
      authenticated: true,
      golden: false,
    },
    {
      name: "player-manage",
      surface: "app",
      path: `${prefix}/players/${alias}/manage`,
      authenticated: true,
      golden: false,
    },
    // The redesigned Match page: a ranked win with a timeline, an LP change and
    // two tracked friends on the audit player's team.
    {
      name: "consumer-match",
      surface: "app",
      path: `/app/players/${playerId}/matches/${matchId}`,
      authenticated: true,
      golden: false,
    },
    // An Arena game: eight duos in placement order, the audit player's second.
    {
      name: "consumer-match-arena",
      surface: "app",
      path: `/app/players/${playerId}/matches/${arenaMatchId}`,
      authenticated: true,
      golden: true,
    },
    {
      name: "competitions",
      surface: "app",
      path: `${prefix}/competitions`,
      authenticated: true,
      golden: true,
    },
    {
      name: "competition-new",
      surface: "app",
      path: `${prefix}/competitions/new`,
      authenticated: true,
      golden: false,
    },
    {
      name: "competition-detail",
      surface: "app",
      path: `${prefix}/competitions/${competitionId}`,
      authenticated: true,
      golden: true,
    },
    {
      name: "competition-edit",
      surface: "app",
      path: `${prefix}/competitions/${competitionId}/edit`,
      authenticated: true,
      golden: false,
    },
    {
      name: "reports",
      surface: "app",
      path: `${prefix}/reports`,
      authenticated: true,
      golden: true,
    },
    {
      name: "reports-help",
      surface: "app",
      path: `${prefix}/reports/help`,
      authenticated: true,
      golden: false,
    },
    {
      name: "report-new",
      surface: "app",
      path: `${prefix}/reports/new`,
      authenticated: true,
      golden: false,
    },
    {
      name: "report-detail",
      surface: "app",
      path: `${prefix}/reports/${reportId}`,
      authenticated: true,
      golden: true,
    },
    {
      name: "report-edit",
      surface: "app",
      path: `${prefix}/reports/${reportId}/edit`,
      authenticated: true,
      golden: false,
    },
    {
      name: "audit",
      surface: "app",
      path: `${prefix}/audit`,
      authenticated: true,
      golden: false,
    },
    {
      name: "access",
      surface: "app",
      path: `${prefix}/access`,
      authenticated: true,
      golden: false,
    },
    // Clash and Dares are flag-gated; the fixture guild override renders them.
    {
      name: "clash",
      surface: "app",
      path: "/app/clash",
      authenticated: true,
      golden: false,
    },
    {
      name: "dares",
      surface: "app",
      path: "/app/dares",
      authenticated: true,
      golden: false,
    },
    {
      name: "dares-settings",
      surface: "app",
      path: "/app/dares/settings",
      authenticated: true,
      golden: false,
    },
    // The seed's game in progress (backend testing/design-audit/live-roster.ts): a
    // friend on Ahri in mid, six minutes in at the time of seeding.
    {
      name: "live",
      surface: "app",
      path: "/app/live",
      authenticated: true,
      golden: true,
    },
    {
      name: "live-game",
      surface: "app",
      path: `/app/live/${liveMatchId}`,
      authenticated: true,
      golden: true,
    },
    // The seeded server: its ladder, the week's awards, duos and plays.
    {
      name: "server",
      surface: "app",
      path: `/app/servers/${guildId}`,
      authenticated: true,
      golden: true,
    },
    // The viewer beside Marrow: nine games together, three against each
    // other (backend design-audit-compare-fixture.ts).
    {
      name: "compare",
      surface: "app",
      path: `/app/compare/${compareLeftId}/${compareRightId}`,
      authenticated: true,
      golden: true,
    },
    // The seeded Ahri against Syndra in mid (backend design-audit champion
    // fixture): the viewer's five games and the friends' four, with Ahri's
    // generated tips for the pair.
    {
      name: "matchup-app",
      surface: "app",
      path: "/app/champions/103/middle/vs/134",
      authenticated: true,
      golden: true,
    },
    // Ahri against Zed: nobody played it, and both sides have generated tips,
    // so the other side's closed row shows under them.
    {
      name: "matchup-app-tips",
      surface: "app",
      path: "/app/champions/103/middle/vs/238",
      authenticated: true,
      golden: false,
    },
  ];
}
