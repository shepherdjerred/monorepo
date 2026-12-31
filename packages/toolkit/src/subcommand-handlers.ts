export type SubcommandHandler = (
  subcommand: string | undefined,
  args: string[],
) => Promise<void>;

/** Workflow commands dispatched as `<command> <subcommand> [args...]`. */
export const SUBCOMMAND_HANDLERS = new Map(
  Object.entries<() => Promise<SubcommandHandler>>({
    artifacts: () =>
      import("./commands/artifacts/handler.ts").then(
        (m) => m.handleArtifactsCommand,
      ),
    browser: () =>
      import("./commands/browser/handler.ts").then(
        (m) => m.handleBrowserCommand,
      ),
    forum: () =>
      import("./handlers/forum.ts").then((m) => m.handleForumCommand),
    incident: () =>
      import("./handlers/incident/index.ts").then(
        (m) => m.handleIncidentCommand,
      ),
    security: () =>
      import("./commands/security/handler.ts").then(
        (m) => m.handleSecurityCommand,
      ),
    promotion: () =>
      import("./handlers/promotion.ts").then((m) => m.handlePromotionCommand),
    tracker: () =>
      import("./handlers/tracker.ts").then((m) => m.handleTrackerCommand),
    experiments: () =>
      import("./handlers/experiments/index.ts").then(
        (m) => m.handleExperimentsCommand,
      ),
    agent: () =>
      import("./commands/agent.ts").then((m) => m.handleAgentCommand),
    check: () =>
      import("./handlers/check/index.ts").then((m) => m.handleCheckCommand),
    ci: () => import("./handlers/ci.ts").then((m) => m.handleCiCommand),
    merge: () =>
      import("./handlers/merge.ts").then((m) => m.handleMergeCommand),
    deploy: () =>
      import("./handlers/deploy.ts").then((m) => m.handleDeployCommand),
    service: () =>
      import("./handlers/service/index.ts").then((m) => m.handleServiceCommand),
    alerts: () =>
      import("./handlers/alerts.ts").then((m) => m.handleAlertsCommand),
    mail: () =>
      import("./handlers/mail/index.ts").then((m) => m.handleMailCommand),
    golink: () =>
      import("@shepherdjerred/ops-clients/golink/cli.ts").then(
        (m) => m.handleGolinkCommand,
      ),
    charts: () =>
      import("@shepherdjerred/ops-clients/charts/cli.ts").then(
        (m) => m.handleChartsCommand,
      ),
    "ci-cache": () =>
      import("@shepherdjerred/ops-clients/ci-cache/cli.ts").then((m) => m.cli),
    "code-review": () =>
      import("@shepherdjerred/ops-clients/code-review/cli.ts").then(
        (m) => m.cli,
      ),
    "test-engine": () =>
      import("@shepherdjerred/ops-clients/test-engine/cli.ts").then(
        (m) => m.cli,
      ),
    reports: () =>
      import("@shepherdjerred/ops-clients/reports/cli.ts").then((m) => m.cli),
    renovate: () =>
      import("@shepherdjerred/ops-clients/renovate/cli.ts").then((m) => m.cli),
    ops: () => import("./handlers/ops.ts").then((m) => m.handleOpsCommand),
    scout: () =>
      import("./handlers/scout.ts").then((m) => m.handleScoutCommand),
    errors: () =>
      import("./handlers/errors/index.ts").then((m) => m.handleErrorsCommand),
    analytics: () =>
      import("./handlers/analytics/index.ts").then(
        (m) => m.handleAnalyticsCommand,
      ),
    flags: () =>
      import("./handlers/flags/index.ts").then((m) => m.handleFlagsCommand),
    discord: () =>
      import("./handlers/discord.ts").then((m) => m.handleDiscordCommand),
    mc: () => import("./handlers/mc.ts").then((m) => m.handleMcCommand),
    monarch: () =>
      import("./commands/monarch/handler.ts").then(
        (m) => m.handleMonarchCommand,
      ),
    finance: () =>
      import("./commands/finance/index.ts").then((m) => m.handleFinanceCommand),
    ha: () => import("./commands/ha/handler.ts").then((m) => m.handleHaCommand),
    "storm-forum": async () => {
      const [cli, credentials] = await Promise.all([
        import("@shepherdjerred/ops-clients/storm-forum/cli.ts"),
        import("#lib/credentials.ts"),
      ]);
      return (subcommand, args) =>
        cli.handleStormForumCommand(subcommand, args, {
          resolveApiKey: async () => {
            const name = "STORM_FORUM_API_KEY";
            const values = await credentials.resolveCredentialValues([name]);
            return values[name] ?? "";
          },
        });
    },
    share: () =>
      import("./commands/share/handler.ts").then((m) => m.handleShareCommand),
    gsc: () =>
      import("./handlers/web-insights/gsc.ts").then((m) => m.handleGscCommand),
    pinterest: () =>
      import("./handlers/pinterest/index.ts").then(
        (m) => m.handlePinterestCommand,
      ),
    bing: () =>
      import("./handlers/web-insights/bing.ts").then(
        (m) => m.handleBingCommand,
      ),
    edge: () =>
      import("./handlers/web-insights/edge.ts").then(
        (m) => m.handleEdgeCommand,
      ),
    perf: () =>
      import("./handlers/web-insights/perf.ts").then(
        (m) => m.handlePerfCommand,
      ),
    seo: () =>
      import("./handlers/web-insights/seo.ts").then((m) => m.handleSeoCommand),
    insights: () =>
      import("./handlers/web-insights/insights.ts").then(
        (m) => m.handleInsightsCommand,
      ),
    tend: () =>
      import("./commands/tend/tend.ts").then((m) => m.handleTendCommand),
    expose: () =>
      import("./commands/tend/expose.ts").then((m) => m.handleExposeCommand),
    llm: () => import("./commands/llm.ts").then((m) => m.handleLlmCommand),
  }),
);
