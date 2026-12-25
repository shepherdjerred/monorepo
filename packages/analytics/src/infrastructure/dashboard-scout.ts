import type { StageFilter } from "#shared/contract.ts";
import type { DashboardTile } from "#shared/dashboards.ts";
import type { AnalyticsRepository } from "./repository.ts";

export async function buildScoutGrowthTiles(
  repo: AnalyticsRepository,
  days: number,
  stage: StageFilter,
  now: Date,
): Promise<DashboardTile[]> {
  const [
    installFunnel,
    dailyActiveGuilds,
    outputMix,
    installsVsRemovals,
    removalsByState,
    ctaAttribution,
  ] = await Promise.all([
    repo.getFunnel(
      {
        days: Math.min(days, 30),
        stage,
        entityKey: "guild",
        windowMinutes: 60 * 24 * 14,
        filters: [],
        steps: [
          { event: "guild_installed", label: "Guild Installed", filters: [] },
          {
            event: "first_subscription_created",
            label: "First Subscription",
            filters: [],
          },
          {
            event: "first_core_output_delivered",
            label: "First Output",
            filters: [],
          },
        ],
      },
      now,
    ),
    repo.getTrends(
      {
        days: Math.min(days, 30),
        stage,
        interval: "day",
        timezone: "UTC",
        filters: [],
        series: [
          {
            event: "core_output_delivered",
            label: "Active guilds",
            math: "unique_guilds",
            filters: [],
          },
        ],
      },
      now,
    ),
    repo.getTrends(
      {
        days,
        stage,
        interval: "week",
        timezone: "UTC",
        breakdown: "output_kind",
        filters: [],
        series: [
          {
            event: "core_output_delivered",
            label: "core_output_delivered",
            math: "total",
            filters: [],
          },
        ],
      },
      now,
    ),
    repo.getTrends(
      {
        days,
        stage,
        interval: "week",
        timezone: "UTC",
        filters: [],
        series: [
          {
            event: "guild_installed",
            label: "guild_installed",
            math: "total",
            filters: [],
          },
          {
            event: "guild_removed",
            label: "guild_removed",
            math: "total",
            filters: [],
          },
        ],
      },
      now,
    ),
    repo.getTrends(
      {
        days,
        stage,
        interval: "week",
        timezone: "UTC",
        breakdown: "activation_state",
        filters: [],
        series: [
          {
            event: "guild_removed",
            label: "guild_removed",
            math: "total",
            filters: [],
          },
        ],
      },
      now,
    ),
    repo.getTrends(
      {
        days,
        stage,
        interval: "week",
        timezone: "UTC",
        breakdown: "utm_source",
        filters: [],
        series: [
          {
            event: "get_started_click",
            label: "get_started_click",
            math: "total",
            filters: [],
          },
        ],
      },
      now,
    ),
  ]);

  return [
    {
      id: "install_funnel",
      title: "Install funnel: installed -> first subscription -> first output",
      description: "14-day ordered guild activation funnel.",
      kind: "funnel",
      data: installFunnel,
    },
    {
      id: "daily_active_guilds",
      title: "Daily active guilds",
      description:
        "Distinct guild_id receiving core_output_delivered each day.",
      kind: "trend",
      display: "line",
      data: dailyActiveGuilds,
    },
    {
      id: "core_output_mix",
      title: "Core output mix by kind (weekly)",
      description: "Weekly core outputs broken down by output_kind.",
      kind: "trend",
      display: "stacked_bar",
      data: outputMix,
    },
    {
      id: "installs_vs_removals",
      title: "Installs vs removals (weekly)",
      description: "Weekly guild installs alongside guild removals.",
      kind: "trend",
      display: "bar",
      data: installsVsRemovals,
    },
    {
      id: "removals_by_activation_state",
      title: "Removals by activation state",
      description:
        "Weekly guild_removed events broken down by activation_state.",
      kind: "trend",
      display: "stacked_bar",
      data: removalsByState,
    },
    {
      id: "get_started_cta_attribution",
      title: "Get Started CTA clicks by source (install proxy)",
      description: "Weekly get_started_click events broken down by utm_source.",
      kind: "trend",
      display: "stacked_bar",
      data: ctaAttribution,
    },
  ];
}

export async function buildScoutFeaturesTiles(
  repo: AnalyticsRepository,
  days: number,
  stage: StageFilter,
  now: Date,
): Promise<DashboardTile[]> {
  const [progression, creationUsage, discordCommands, voiceQuestions] =
    await Promise.all([
      repo.getTrends(
        {
          days,
          stage,
          interval: "week",
          timezone: "UTC",
          filters: [],
          series: [
            "hall_record_broken",
            "hall_settings_changed",
            "hall_baseline_requested",
            "challenge_run_started",
            "challenge_template_published",
            "duel_challenge_issued",
            "duel_event_created",
          ].map((event) => ({
            event,
            label: event,
            math: "total",
            filters: [],
          })),
        },
        now,
      ),
      repo.getTrends(
        {
          days,
          stage,
          interval: "week",
          timezone: "UTC",
          filters: [],
          series: [
            "report_created",
            "report_run",
            "competition_created",
            "explore_turn_finished",
            "player_profile_opened",
          ].map((event) => ({
            event,
            label: event,
            math: "total",
            filters: [],
          })),
        },
        now,
      ),
      repo.getTrends(
        {
          days,
          stage,
          interval: "week",
          timezone: "UTC",
          breakdown: "command_name",
          filters: [],
          series: [
            {
              event: "discord_command_used",
              label: "discord_command_used",
              math: "total",
              filters: [],
            },
          ],
        },
        now,
      ),
      repo.getTrends(
        {
          days,
          stage,
          interval: "week",
          timezone: "UTC",
          breakdown: "outcome",
          filters: [],
          series: [
            {
              event: "voice_question_asked",
              label: "voice_question_asked",
              math: "total",
              filters: [],
            },
          ],
        },
        now,
      ),
    ]);

  return [
    {
      id: "scout_progression_actions_weekly",
      title: "Progression feature actions (weekly)",
      description: "Hall of Fame, challenge, and duel actions per week.",
      kind: "trend",
      display: "line",
      data: progression,
    },
    {
      id: "scout_creation_usage_weekly",
      title: "Creation and usage events (weekly)",
      description:
        "Reports, competitions, Explore turns, and player profile opens per week.",
      kind: "trend",
      display: "line",
      data: creationUsage,
    },
    {
      id: "scout_discord_commands_by_name",
      title: "Discord commands by name (weekly)",
      description: "Which slash commands members actually run.",
      kind: "trend",
      display: "stacked_bar",
      data: discordCommands,
    },
    {
      id: "scout_voice_questions_by_outcome",
      title: "Voice questions by outcome (weekly)",
      description: "Hey Scout voice questions split by turn outcome.",
      kind: "trend",
      display: "stacked_bar",
      data: voiceQuestions,
    },
  ];
}
