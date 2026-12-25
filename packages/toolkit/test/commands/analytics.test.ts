import { seedAnalyticsFixture } from "@shepherdjerred/analytics/infrastructure/memory/fixture-seed.ts";
import { createInMemoryAnalyticsRepository } from "@shepherdjerred/analytics/infrastructure/memory/in-memory-repository.ts";
import { createAdminServer } from "@shepherdjerred/analytics/server/admin-app.ts";
import {
  AiReferralsOutputSchema,
  FrictionOutputSchema,
  FunnelOutputSchema,
  LiveEventsOutputSchema,
  OverviewOutputSchema,
  RetentionOutputSchema,
  SchemaOutputSchema,
  SessionTimelineOutputSchema,
  SitesOutputSchema,
  SqlQueryOutputSchema,
} from "@shepherdjerred/analytics/contract";
import { PinterestAttributionOutputSchema } from "@shepherdjerred/analytics/shared/ingest-contract.ts";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
  vi,
} from "vitest";
import { z } from "zod";
import { resolveAnalyticsBaseUrl } from "#handlers/analytics/client.ts";
import { formatPinterestMarkdown } from "#handlers/analytics/format-overview.ts";
import {
  dispatchAnalyticsSubcommand,
  handleAnalyticsCommand,
} from "#handlers/analytics/index.ts";
import {
  DashboardOutputSchema,
  DashboardSummarySchema,
} from "@shepherdjerred/analytics/shared/dashboards.ts";

let server: ReturnType<typeof createAdminServer>;
let baseUrl = "";

async function runCli(
  subcommand: string | undefined,
  args: string[],
): Promise<string> {
  const lines: string[] = [];
  const logSpy = vi
    .spyOn(console, "log")
    .mockImplementation((...parts: unknown[]) => {
      lines.push(parts.map(String).join(" "));
    });
  try {
    await dispatchAnalyticsSubcommand(subcommand, args);
    return lines.join("\n");
  } finally {
    logSpy.mockRestore();
  }
}

beforeAll(async () => {
  const repo = createInMemoryAnalyticsRepository();
  await seedAnalyticsFixture(repo);
  server = createAdminServer({
    consoleCaptureEnabled: () => Promise.resolve(true),
    repo,
    hostname: "127.0.0.1",
    port: 0,
  });
  const started = server.start({ handleSignals: false });
  baseUrl = started.url.origin;
});

afterAll(async () => {
  await server.stop();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("toolkit analytics CLI core commands", () => {
  test("prints help without calling the server", async () => {
    const rootHelp = await runCli("--help", []);
    const subHelp = await runCli("funnel", ["--help"]);

    expect(rootHelp).toContain(
      "toolkit analytics - First-party product & web analytics",
    );
    expect(subHelp).toContain("pinterest");
  });

  test("sites, schema, and overview return valid JSON and Markdown", async () => {
    const sitesMd = await runCli("sites", ["--url", baseUrl]);
    expect(sitesMd).toContain("## Analytics Sites");
    expect(sitesMd).toContain("scout-prod");
    expect(sitesMd).not.toContain("fixture-token");

    const sitesJson = SitesOutputSchema.parse(
      JSON.parse(await runCli("sites", ["--url", baseUrl, "--json"])),
    );
    expect(sitesJson.sites.length).toBeGreaterThan(0);

    const schemaMd = await runCli("schema", [
      "--site",
      "scout-prod",
      "--days",
      "30",
      "--url",
      baseUrl,
    ]);
    expect(schemaMd).toContain("## Event Schema (last 30d");
    expect(schemaMd).toContain("guild_installed");

    const schemaJson = SchemaOutputSchema.parse(
      JSON.parse(
        await runCli("schema", [
          "--site",
          "scout-prod",
          "--days",
          "30",
          "--url",
          baseUrl,
          "--json",
        ]),
      ),
    );
    expect(schemaJson.events.some((e) => e.event === "guild_installed")).toBe(
      true,
    );

    const overviewMd = await runCli("overview", [
      "--days",
      "7",
      "--url",
      baseUrl,
    ]);
    expect(overviewMd).toContain("## Analytics Overview (last 7d)");
    expect(overviewMd).toContain("### Sites");

    const overviewJson = OverviewOutputSchema.parse(
      JSON.parse(
        await runCli("overview", ["--days", "30", "--url", baseUrl, "--json"]),
      ),
    );
    expect(overviewJson.windowDays).toBe(30);
    expect(overviewJson.totals.pageviewsWindow).toBeGreaterThan(0);
  });

  test("dashboard list and dashboard show render built-in dashboards", async () => {
    const listMd = await runCli("dashboard", ["list", "--url", baseUrl]);
    expect(listMd).toContain("## Dashboards (7)");
    expect(listMd).toContain("paid-acquisition");

    const listJson = z
      .array(DashboardSummarySchema)
      .parse(
        JSON.parse(
          await runCli("dashboard", ["list", "--url", baseUrl, "--json"]),
        ),
      );
    expect(listJson).toHaveLength(7);

    const paidMd = await runCli("dashboard", [
      "show",
      "paid-acquisition",
      "--days",
      "30",
      "--url",
      baseUrl,
    ]);
    expect(paidMd).toContain("## Pinterest Traffic");

    const paidJson = DashboardOutputSchema.parse(
      JSON.parse(
        await runCli("dashboard", [
          "show",
          "paid-acquisition",
          "--days",
          "30",
          "--url",
          baseUrl,
          "--json",
        ]),
      ),
    );
    expect(paidJson.id).toBe("paid-acquisition");
    expect(paidJson.tiles.length).toBeGreaterThan(0);

    const scoutMd = await runCli("dashboard", [
      "show",
      "scout-growth",
      "--days",
      "90",
      "--url",
      baseUrl,
    ]);
    expect(scoutMd).toContain("## Scout Growth & Retention");

    const stormMd = await runCli("dashboard", [
      "show",
      "storm-product",
      "--days",
      "90",
      "--site",
      "ts-mc",
      "--url",
      baseUrl,
    ]);
    expect(stormMd).toContain("## The Storm — Product Metrics");
  });

  test("funnel and retention compute analytical results", async () => {
    const funnelMd = await runCli("funnel", [
      "--steps",
      "get_started_click,guild_installed,first_subscription_created",
      "--window",
      "7d",
      "--site",
      "scout-prod",
      "--days",
      "30",
      "--url",
      baseUrl,
    ]);
    expect(funnelMd).toContain("## Funnel (window: 7d");
    expect(funnelMd).toContain("guild_installed");

    const funnelJson = FunnelOutputSchema.parse(
      JSON.parse(
        await runCli("funnel", [
          "--steps",
          "get_started_click,guild_installed",
          "--window",
          "24h",
          "--site",
          "scout-prod",
          "--days",
          "30",
          "--url",
          baseUrl,
          "--json",
        ]),
      ),
    );
    expect(funnelJson.windowMinutes).toBe(1440);
    expect(funnelJson.steps).toHaveLength(2);

    const retentionMd = await runCli("retention", [
      "--cohort",
      "storm_session_started",
      "--return",
      "storm_feature_interacted",
      "--interval",
      "week",
      "--tz",
      "America/Los_Angeles",
      "--days",
      "90",
      "--site",
      "ts-mc",
      "--url",
      baseUrl,
    ]);
    expect(retentionMd).toContain(
      "## Retention (weekly, tz: America/Los_Angeles)",
    );

    const retentionJson = RetentionOutputSchema.parse(
      JSON.parse(
        await runCli("retention", [
          "--cohort",
          "storm_session_started",
          "--return",
          "storm_feature_interacted",
          "--interval",
          "day",
          "--tz",
          "UTC",
          "--days",
          "90",
          "--site",
          "ts-mc",
          "--url",
          baseUrl,
          "--json",
        ]),
      ),
    );
    expect(retentionJson.period).toBe("day");
    expect(retentionJson.timezone).toBe("UTC");
  });
});

describe("toolkit analytics CLI exploration, SQL, and validation", () => {
  test("friction, session, events, sql, and pinterest work end-to-end", async () => {
    const frictionMd = await runCli("friction", [
      "--days",
      "7",
      "--url",
      baseUrl,
    ]);
    expect(frictionMd).toContain("## UX Friction Hotspots (last 7d)");

    const frictionJson = FrictionOutputSchema.parse(
      JSON.parse(
        await runCli("friction", ["--days", "7", "--url", baseUrl, "--json"]),
      ),
    );
    expect(frictionJson.hotspots.length).toBeGreaterThan(0);
    const sampleSessionId = frictionJson.hotspots[0]?.sampleSessionId;
    if (sampleSessionId === null || sampleSessionId === undefined) {
      throw new Error(
        "Expected at least one friction hotspot with sampleSessionId",
      );
    }
    expect(sampleSessionId.length).toBeGreaterThan(0);

    const sessionMd = await runCli("session", [
      sampleSessionId,
      "--url",
      baseUrl,
    ]);
    expect(sessionMd).toContain(`## Session: \`${sampleSessionId}\``);

    const sessionJson = SessionTimelineOutputSchema.parse(
      JSON.parse(
        await runCli("session", [sampleSessionId, "--url", baseUrl, "--json"]),
      ),
    );
    expect(sessionJson.sessionId).toBe(sampleSessionId);
    expect(sessionJson.events.length).toBeGreaterThan(0);

    const eventsMd = await runCli("events", [
      "--site",
      "scout-prod",
      "--event",
      "guild_installed",
      "--guild",
      "guild_1001",
      "--limit",
      "10",
      "--url",
      baseUrl,
    ]);
    expect(eventsMd).toContain("## Live Events");
    expect(eventsMd).toContain("guild_1001");

    const eventsJson = LiveEventsOutputSchema.parse(
      JSON.parse(
        await runCli("events", [
          "--site",
          "scout-prod",
          "--guild",
          "guild_1001",
          "--distinct-id",
          "discord_user_1",
          "--limit",
          "10",
          "--url",
          baseUrl,
          "--json",
        ]),
      ),
    );
    expect(eventsJson.items.length).toBeGreaterThan(0);
    expect(
      eventsJson.items.every((item) => item.guildId === "guild_1001"),
    ).toBe(true);
    expect(
      eventsJson.items.every((item) => item.distinctId === "discord_user_1"),
    ).toBe(true);

    const sqlMd = await runCli("sql", [
      "SELECT site_key, hostname FROM public_sites",
      "--format",
      "markdown",
      "--limit",
      "5",
      "--url",
      baseUrl,
    ]);
    expect(sqlMd).toContain("| site_key | hostname |");
    expect(sqlMd).toContain("Returned 5 rows");

    const sqlCsv = await runCli("sql", [
      "SELECT site_key, hostname FROM public_sites",
      "--format",
      "csv",
      "--limit",
      "3",
      "--url",
      baseUrl,
    ]);
    expect(sqlCsv.split("\n")[0]).toBe("site_key,hostname,enabled");

    const sqlJson = SqlQueryOutputSchema.parse(
      JSON.parse(
        await runCli("sql", [
          "SELECT site_key, hostname FROM public_sites",
          "--format",
          "json",
          "--limit",
          "2",
          "--url",
          baseUrl,
        ]),
      ),
    );
    expect(sqlJson.rowCount).toBe(2);
    expect(sqlJson.truncated).toBe(true);

    const pinMd = await runCli("pinterest", ["--days", "30", "--url", baseUrl]);
    expect(pinMd).toContain("## Pinterest Traffic (last 30d)");
    expect(pinMd).toContain("Install attribution is unavailable");
    expect(pinMd).toContain("**Guild Installs:** unavailable");
    expect(pinMd).not.toContain("**Spend:**");
    expect(pinMd).not.toContain("Impressions");

    const pinJson = PinterestAttributionOutputSchema.parse(
      JSON.parse(
        await runCli("pinterest", ["--days", "30", "--url", baseUrl, "--json"]),
      ),
    );
    expect(pinJson.campaigns).toHaveLength(1);
    expect(pinJson.summary.spendUsd).toBeGreaterThan(0);
    const campaignId = pinJson.campaigns[0]?.entityId;
    if (campaignId === undefined) throw new Error("Expected fixture campaign");
    const filtered = await runCli("pinterest", [
      "--days",
      "30",
      "--campaign",
      campaignId,
      "--url",
      baseUrl,
    ]);
    expect(filtered).toContain(
      `**Pinterest-tagged sessions (all sites, campaign ${campaignId}):**`,
    );
    const filteredJson = PinterestAttributionOutputSchema.parse(
      JSON.parse(
        await runCli("pinterest", [
          "--days",
          "30",
          "--campaign",
          campaignId,
          "--url",
          baseUrl,
          "--json",
        ]),
      ),
    );
    expect(filteredJson.campaigns.map((campaign) => campaign.entityId)).toEqual(
      [campaignId],
    );
  });
});

describe("toolkit analytics Pinterest and validation", () => {
  test("distinguishes unavailable Pinterest attribution from zero", async () => {
    const pinJson = PinterestAttributionOutputSchema.parse(
      JSON.parse(
        await runCli("pinterest", ["--days", "30", "--url", baseUrl, "--json"]),
      ),
    );
    const unmapped = formatPinterestMarkdown({
      ...pinJson,
      summary: {
        ...pinJson.summary,
        sessions: 0,
        getStartedClicks: 0,
        trafficAvailable: false,
      },
    });
    expect(unmapped).toContain(
      "**Pinterest-tagged sessions (all sites):** unavailable",
    );
    expect(unmapped).toContain("**Get Started CTA:** unavailable");
    const legacy = PinterestAttributionOutputSchema.parse(
      JSON.parse(
        JSON.stringify(pinJson, (key, value: unknown) =>
          key === "trafficAvailable" ||
          key === "installAttributionAvailable" ||
          key === "adMetricsScope" ||
          key === "trafficSiteKey"
            ? undefined
            : value,
        ),
      ),
    );
    const legacyMarkdown = formatPinterestMarkdown(legacy);
    expect(legacyMarkdown).toContain("**Guild Installs:** unavailable");
    expect(legacyMarkdown).toContain(
      "**Pinterest-tagged sessions (all sites):** unavailable",
    );
    const oldServerResponse = structuredClone(pinJson);
    Reflect.deleteProperty(oldServerResponse, "installAttributionAvailable");
    Reflect.deleteProperty(oldServerResponse, "adMetricsScope");
    Reflect.deleteProperty(oldServerResponse, "trafficSiteKey");
    Reflect.deleteProperty(oldServerResponse, "observedScoutPinterestInstalls");
    Reflect.deleteProperty(oldServerResponse.summary, "trafficAvailable");
    for (const row of oldServerResponse.campaigns) {
      Reflect.deleteProperty(row, "trafficAvailable");
    }
    expect(formatPinterestMarkdown(oldServerResponse)).toContain(
      "**Pinterest-tagged sessions (all sites):** unavailable",
    );
    expect(formatPinterestMarkdown(oldServerResponse)).not.toContain(
      "Self-reported Scout Pinterest install events",
    );
    const siteMarkdown = formatPinterestMarkdown({
      ...pinJson,
      trafficSiteKey: "scout-prod",
      adMetricsScope: "campaign",
    });
    expect(siteMarkdown).toContain(
      "**Pinterest-tagged sessions (scout-prod):**",
    );
  });

  test("validates URLs, flags, missing sessions, and rejected SQL cleanly", async () => {
    expect(() =>
      resolveAnalyticsBaseUrl("https://user:pass@analytics.example.test"),
    ).toThrow(/credentials/u);
    expect(() =>
      resolveAnalyticsBaseUrl("ftp://analytics.example.test"),
    ).toThrow(/http or https/u);
    expect(
      resolveAnalyticsBaseUrl("https://analytics.example.test/trpc/"),
    ).toBe("https://analytics.example.test");

    await expect(
      dispatchAnalyticsSubcommand("session", [
        "missing-session",
        "--url",
        baseUrl,
      ]),
    ).rejects.toThrow("Session not found: missing-session");

    await expect(
      dispatchAnalyticsSubcommand("sql", [
        "DROP TABLE events",
        "--url",
        baseUrl,
      ]),
    ).rejects.toThrow(/SELECT/iu);

    await expect(
      dispatchAnalyticsSubcommand("funnel", [
        "--steps",
        "only_one",
        "--url",
        baseUrl,
      ]),
    ).rejects.toThrow(/between 2 and 8/u);

    await expect(
      dispatchAnalyticsSubcommand("funnel", [
        "--steps",
        "a,b",
        "--window",
        "bogus",
        "--url",
        baseUrl,
      ]),
    ).rejects.toThrow(/Invalid --window/u);

    await expect(
      dispatchAnalyticsSubcommand("dashboard", [
        "show",
        "nonexistent",
        "--url",
        baseUrl,
      ]),
    ).rejects.toThrow(/Unknown dashboard ID/u);

    const stderrLines: string[] = [];
    vi.spyOn(console, "error").mockImplementation((...parts: unknown[]) => {
      stderrLines.push(parts.map(String).join(" "));
    });
    const exitSpy = vi.spyOn(process, "exit").mockImplementation(() => {
      throw new Error("EXIT_CALLED");
    });

    await expect(handleAnalyticsCommand("unknown-verb", [])).rejects.toThrow(
      "EXIT_CALLED",
    );
    expect(exitSpy).toHaveBeenCalledWith(1);
    expect(stderrLines.join("\n")).toContain(
      "Unknown analytics subcommand: unknown-verb",
    );
  });
});

describe("toolkit analytics CLI AI referral attribution", () => {
  test("ai-referrals renders Markdown and JSON with site filtering", async () => {
    const aiMd = await runCli("ai-referrals", [
      "--days",
      "30",
      "--url",
      baseUrl,
    ]);
    expect(aiMd).toContain("## AI Referrals (last 30d)");
    expect(aiMd).toContain("### By Provider");
    expect(aiMd).toContain("ChatGPT (`chatgpt`)");
    expect(aiMd).toContain("### By Site");
    expect(aiMd).toContain("### Top Landing Pages");
    expect(aiMd).toContain(
      "| Site | Host | Path | Provider | Pageviews | Visitors |",
    );
    expect(aiMd).toContain("| sjer-red | sjer.red |");

    const aiJson = AiReferralsOutputSchema.parse(
      JSON.parse(
        await runCli("ai-referrals", [
          "--days",
          "30",
          "--site",
          "sjer-red",
          "--stage",
          "prod",
          "--url",
          baseUrl,
          "--json",
        ]),
      ),
    );
    expect(aiJson.windowDays).toBe(30);
    expect(aiJson.summary.pageviews).toBe(5);
    expect(aiJson.byProvider.some((p) => p.provider === "chatgpt")).toBe(true);
    expect(aiJson.bySite).toHaveLength(1);
    expect(aiJson.bySite[0]?.siteKey).toBe("sjer-red");
  });
});
