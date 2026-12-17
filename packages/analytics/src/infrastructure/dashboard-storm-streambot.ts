import type { DashboardTile, StageFilter } from "#shared/contract.ts";
import {
  buildStormDiscordArchiveTiles,
  STORM_DISCORD_GUILD_KEY,
} from "./dashboard-storm-discord.ts";
import type { AnalyticsRepository } from "./repository.ts";

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

export async function buildStormProductTiles(
  repo: AnalyticsRepository,
  days: number,
  stage: StageFilter,
  now: Date,
): Promise<DashboardTile[]> {
  const effectiveStage = stage === "all" ? "prod" : stage;
  const [stats, discordArchive, retention] = await Promise.all([
    repo.getStormProductStats(days, effectiveStage, now),
    repo.getDiscordArchiveStats(STORM_DISCORD_GUILD_KEY),
    repo.getRetention(
      {
        days,
        siteKey: "ts-mc",
        source: "minecraft",
        stage: effectiveStage,
        cohortEvent: "storm_session_started",
        returnEvent: null,
        period: "week",
        periods: 4,
        timezone: "America/Los_Angeles",
        firstSeenOnly: true,
        excludeIncompleteFollowingPeriod: true,
        filters: [],
      },
      now,
    ),
  ]);

  return [
    {
      id: "active_players",
      title: "Unique players: daily, weekly, monthly",
      description:
        "Players seen in the last 1, 7 and 30 days, including connections spanning midnight.",
      kind: "stat",
      items: [
        { label: "Daily Players", value: stats.activePlayers.dailyPlayers },
        { label: "Weekly Players", value: stats.activePlayers.weeklyPlayers },
        { label: "Monthly Players", value: stats.activePlayers.monthlyPlayers },
      ],
    },
    {
      id: "new_returning",
      title: "Daily new and returning players",
      description:
        "New means first seen by this collector; Pacific calendar days.",
      kind: "trend",
      display: "line",
      data: {
        interval: "day",
        buckets: stats.dailyNewReturning.map((r) => r.day),
        series: [
          {
            label: "New Players",
            event: null,
            breakdownValue: "new",
            values: stats.dailyNewReturning.map((r) => r.newPlayers),
            total: stats.dailyNewReturning.reduce(
              (acc, r) => acc + r.newPlayers,
              0,
            ),
          },
          {
            label: "Returning Players",
            event: null,
            breakdownValue: "returning",
            values: stats.dailyNewReturning.map((r) => r.returningPlayers),
            total: stats.dailyNewReturning.reduce(
              (acc, r) => acc + r.returningPlayers,
              0,
            ),
          },
        ],
      },
    },
    {
      id: "playtime",
      title: "Daily connected and active hours",
      description:
        "Active time excludes Essentials AFK. Intervals split at Pacific midnight.",
      kind: "trend",
      display: "line",
      data: {
        interval: "day",
        buckets: stats.dailyPlaytime.map((r) => r.day),
        series: [
          {
            label: "Connected Hours",
            event: "storm_playtime_recorded",
            breakdownValue: "connected_hours",
            values: stats.dailyPlaytime.map((r) => round2(r.connectedHours)),
            total: round2(
              stats.dailyPlaytime.reduce((acc, r) => acc + r.connectedHours, 0),
            ),
          },
          {
            label: "Active Hours",
            event: "storm_playtime_recorded",
            breakdownValue: "active_hours",
            values: stats.dailyPlaytime.map((r) => round2(r.activeHours)),
            total: round2(
              stats.dailyPlaytime.reduce((acc, r) => acc + r.activeHours, 0),
            ),
          },
        ],
      },
    },
    {
      id: "modes",
      title: "Playtime by mode",
      description:
        "Survival, arenas and Search and Destroy, including accepted lobby and spectator membership.",
      kind: "table",
      columns: ["mode", "connected_hours", "active_hours", "unique_players"],
      rows: stats.playtimeByMode.map((m) => ({
        mode: m.mode,
        connected_hours: round2(m.connectedHours),
        active_hours: round2(m.activeHours),
        unique_players: m.uniquePlayers,
      })),
    },
    {
      id: "sessions",
      title: "Completed sessions",
      description: "Mean connected and active minutes for completed sessions.",
      kind: "stat",
      items: [
        { label: "Sessions", value: stats.completedSessions.sessions },
        {
          label: "Mean Connected Minutes",
          value: round2(stats.completedSessions.meanConnectedMinutes),
          unit: "min",
        },
        {
          label: "Mean Active Minutes",
          value: round2(stats.completedSessions.meanActiveMinutes),
          unit: "min",
        },
      ],
    },
    {
      id: "first_sessions",
      title: "New players: first-session engagement",
      description:
        "Completed first sessions observed by this collector. Ten active minutes is an engagement signal.",
      kind: "stat",
      items: [
        {
          label: "Completed First Sessions",
          value: stats.firstSessions.completedFirstSessions,
        },
        {
          label: "Mean Active Minutes",
          value: round2(stats.firstSessions.meanActiveMinutes),
          unit: "min",
        },
        {
          label: "Reached 10 Active Minutes",
          value: stats.firstSessions.reachedTenActiveMinutes,
        },
      ],
    },
    {
      id: "features",
      title: "Features: interactions and unique players",
      description: "Successful feature interactions by bounded action.",
      kind: "table",
      columns: ["feature", "action", "interactions", "unique_players"],
      rows: stats.features.map((f) => ({
        feature: f.feature,
        action: f.action,
        interactions: f.interactions,
        unique_players: f.uniquePlayers,
      })),
    },
    {
      id: "discord_invites",
      title: "Discord invites by surface",
      description:
        "Per-surface Discord invite joins (hourly guild snapshots) and outbound web clicks.",
      kind: "table",
      columns: [
        "surface",
        "category",
        "code",
        "total_uses",
        "period_joins",
        "web_clicks",
      ],
      rows: stats.discordInvites.map((inv) => ({
        surface: inv.surface,
        category: inv.category,
        code: inv.code,
        total_uses: inv.totalUses,
        period_joins: inv.periodJoins,
        web_clicks: inv.webClicks,
      })),
    },
    {
      id: "retention",
      title: "New player retention: following week",
      description:
        "Pacific Monday cohorts of players first seen by analytics. Shows only cohorts whose entire following week has elapsed.",
      kind: "retention",
      data: retention,
    },
    ...buildStormDiscordArchiveTiles(discordArchive),
  ];
}

export async function buildStreambotUsageTiles(
  repo: AnalyticsRepository,
  days: number,
  stage: StageFilter,
  now: Date,
): Promise<DashboardTile[]> {
  const weekly = (options: {
    readonly event: string | null;
    readonly breakdown?: string;
    readonly math?: "total" | "dau";
    readonly filters?: {
      readonly key: string;
      readonly operator: "exact";
      readonly value: string;
    }[];
  }) =>
    repo.getTrends(
      {
        days,
        stage,
        interval: "week",
        timezone: "UTC",
        ...(options.breakdown === undefined
          ? {}
          : { breakdown: options.breakdown }),
        filters: options.filters ?? [],
        series: [
          {
            event: options.event,
            label: options.event ?? "All events",
            math: options.math ?? "total",
            filters: [],
          },
        ],
      },
      now,
    );

  const [
    wau,
    playsBySurface,
    playsByPlacement,
    playsBySelectionKind,
    commandsByAction,
    searchToPlay,
    stationByKind,
    stationByScope,
    playlistActions,
    signIns,
    listenVsWatch,
    errorsByCode,
    pageviewsByRoute,
  ] = await Promise.all([
    weekly({
      event: null,
      math: "dau",
      filters: [{ key: "app", operator: "exact", value: "streambot" }],
    }),
    weekly({ event: "streambot_play_requested", breakdown: "surface" }),
    weekly({ event: "streambot_play_requested", breakdown: "placement" }),
    weekly({ event: "streambot_play_requested", breakdown: "selection_kind" }),
    weekly({ event: "streambot_command_used", breakdown: "action" }),
    repo.getFunnel(
      {
        days,
        stage,
        entityKey: "person",
        windowMinutes: 30,
        filters: [],
        steps: [
          {
            event: "streambot_search_performed",
            label: "Search Performed",
            filters: [],
          },
          {
            event: "streambot_play_requested",
            label: "Play Requested",
            filters: [],
          },
        ],
      },
      now,
    ),
    weekly({ event: "streambot_station_started", breakdown: "kind" }),
    weekly({ event: "streambot_station_started", breakdown: "scope" }),
    weekly({ event: "streambot_playlist_action", breakdown: "action" }),
    weekly({ event: "streambot_web_signed_in" }),
    weekly({
      event: "streambot_result_chosen",
      breakdown: "button",
      filters: [{ key: "offered", operator: "exact", value: "both" }],
    }),
    weekly({ event: "streambot_error_shown", breakdown: "code" }),
    weekly({
      event: "$pageview",
      breakdown: "route",
      filters: [
        { key: "host", operator: "exact", value: "streambot.sjer.red" },
      ],
    }),
  ]);

  return [
    {
      id: "streambot_weekly_active_users",
      title: "Weekly active users",
      description:
        "Distinct pseudonymous users with any Streambot web event, per week.",
      kind: "trend",
      display: "line",
      data: wau,
    },
    {
      id: "streambot_plays_by_surface",
      title: "Play requests by surface (weekly)",
      description:
        "Play requests by entry point: web, slash command, message, voice, or card.",
      kind: "trend",
      display: "stacked_bar",
      data: playsBySurface,
    },
    {
      id: "streambot_plays_by_placement",
      title: "Play requests by placement (weekly)",
      description: "Whether a play request queued, played next, or played now.",
      kind: "trend",
      display: "stacked_bar",
      data: playsByPlacement,
    },
    {
      id: "streambot_plays_by_selection_kind",
      title: "Play requests by selection kind (weekly)",
      description: "The kind of item each play request selected.",
      kind: "trend",
      display: "stacked_bar",
      data: playsBySelectionKind,
    },
    {
      id: "streambot_commands_by_action",
      title: "Remote commands by action (weekly)",
      description: "Which remote controls people use.",
      kind: "trend",
      display: "stacked_bar",
      data: commandsByAction,
    },
    {
      id: "streambot_search_to_play",
      title: "Search to play conversion",
      description:
        "Share of searching users who request a play within 30 minutes.",
      kind: "funnel",
      data: searchToPlay,
    },
    {
      id: "streambot_station_starts_by_kind",
      title: "Station starts by kind (weekly)",
      description: "Radio and TV station starts.",
      kind: "trend",
      display: "stacked_bar",
      data: stationByKind,
    },
    {
      id: "streambot_station_starts_by_scope",
      title: "Station starts by scope (weekly)",
      description: "The scope each station start was seeded from.",
      kind: "trend",
      display: "stacked_bar",
      data: stationByScope,
    },
    {
      id: "streambot_playlist_actions",
      title: "Playlist actions (weekly)",
      description: "Playlist changes by action.",
      kind: "trend",
      display: "stacked_bar",
      data: playlistActions,
    },
    {
      id: "streambot_sign_ins",
      title: "Sign-ins (weekly)",
      description: "Successful Discord sign-ins to the web remote.",
      kind: "trend",
      display: "line",
      data: signIns,
    },
    {
      id: "streambot_listen_vs_watch",
      title: "Listen vs Watch on rows offering both (weekly)",
      description:
        "Which control people pressed on result rows offering both Listen and Watch.",
      kind: "trend",
      display: "stacked_bar",
      data: listenVsWatch,
    },
    {
      id: "streambot_errors_by_code",
      title: "Errors shown by code (weekly)",
      description:
        "Failures the web remote showed beside a control, by shared error code.",
      kind: "trend",
      display: "stacked_bar",
      data: errorsByCode,
    },
    {
      id: "streambot_page_views_by_route",
      title: "Page views by route (weekly)",
      description: "Web remote page views by route pattern.",
      kind: "trend",
      display: "stacked_bar",
      data: pageviewsByRoute,
    },
  ];
}
