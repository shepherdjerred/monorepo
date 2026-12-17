import type { NormalizedEvent, PersonAction } from "#domain/normalize.ts";
import type { ResolvedSitesCatalog } from "#domain/sites-config.ts";
import {
  buildAiReferralEvents,
  buildFrictionEvents,
  buildSiteWebEvents,
  FALLBACK_SITES,
  makeFixtureEvent,
  type SiteSpec,
} from "./fixture-web-events.ts";
import type { AnalyticsRepository } from "#infrastructure/repository.ts";
import { DAY_MS, HOUR_MS } from "#infrastructure/time-helpers.ts";

function buildGuildLifecycle(
  g: number,
  now: Date,
): { readonly events: NormalizedEvent[]; readonly action: PersonAction } {
  const guildId = `guild_${String(1000 + g)}`;
  const anonId = `web_scout-prod_u${String(g % 6)}`;
  const userId = `discord_user_${String(g)}`;
  const base = now.getTime() - g * DAY_MS - 3 * HOUR_MS;
  const isPin = g <= 3;

  const events: NormalizedEvent[] = [
    makeFixtureEvent({
      occurredAt: new Date(base),
      insertId: `fix_cta_${String(g)}`,
      siteKey: "scout-prod",
      host: "scout-for-lol.com",
      pathname: "/",
      event: "get_started_click",
      distinctId: anonId,
      sessionId: `sess_scout-prod_d${String(g)}_u0`,
      utmSource: isPin ? "pinterest" : "organic",
      utmCampaign: isPin ? "scout-lol-ranked-q4" : null,
    }),
    makeFixtureEvent({
      occurredAt: new Date(base + 180_000),
      insertId: `fix_install_${String(g)}`,
      siteKey: "scout-prod",
      source: "discord",
      event: "guild_installed",
      distinctId: userId,
      guildId,
      utmSource: isPin ? "pinterest" : "organic",
      utmCampaign: isPin ? "scout-lol-ranked-q4" : null,
    }),
    makeFixtureEvent({
      occurredAt: new Date(now.getTime() - g * 2 * HOUR_MS),
      insertId: `fix_cmd_${String(g)}`,
      siteKey: "scout-prod",
      source: "discord",
      event: "discord_command_used",
      distinctId: userId,
      guildId,
      properties: { command_name: g % 2 === 0 ? "match" : "leaderboard" },
    }),
    makeFixtureEvent({
      occurredAt: new Date(now.getTime() - g * 3 * HOUR_MS),
      insertId: `fix_hall_${String(g)}`,
      siteKey: "scout-prod",
      source: "discord",
      event: "hall_record_broken",
      distinctId: userId,
      guildId,
    }),
    makeFixtureEvent({
      occurredAt: new Date(now.getTime() - g * 4 * HOUR_MS),
      insertId: `fix_voice_${String(g)}`,
      siteKey: "scout-prod",
      source: "discord",
      event: "voice_question_asked",
      distinctId: userId,
      guildId,
      properties: { outcome: g % 3 === 0 ? "timeout" : "answered" },
    }),
  ];

  if (g <= 5) {
    events.push(
      makeFixtureEvent({
        occurredAt: new Date(base + 600_000),
        insertId: `fix_sub_${String(g)}`,
        siteKey: "scout-prod",
        source: "discord",
        event: "first_subscription_created",
        distinctId: userId,
        guildId,
      }),
    );
  }
  if (g <= 4) {
    events.push(
      makeFixtureEvent({
        occurredAt: new Date(base + 1_200_000),
        insertId: `fix_first_out_${String(g)}`,
        siteKey: "scout-prod",
        source: "discord",
        event: "first_core_output_delivered",
        distinctId: userId,
        guildId,
      }),
      makeFixtureEvent({
        occurredAt: new Date(now.getTime() - g * HOUR_MS),
        insertId: `fix_out_${String(g)}`,
        siteKey: "scout-prod",
        source: "discord",
        event: "core_output_delivered",
        distinctId: userId,
        guildId,
        properties: {
          output_kind: g % 2 === 0 ? "post_match" : "weekly_recap",
        },
      }),
    );
  }

  return {
    events,
    action: {
      kind: "identify",
      distinctId: userId,
      anonymousDistinctId: anonId,
      setProperties: { guild_id: guildId },
      setOnceProperties: { first_channel: isPin ? "pinterest" : "organic" },
      occurredAt: new Date(base + 120_000),
    },
  };
}

function buildStormEvents(now: Date): NormalizedEvent[] {
  const events: NormalizedEvent[] = [];
  for (let p = 1; p <= 4; p += 1) {
    const playerUuid = `mc_player_${String(p)}`;
    const firstSeen = new Date(now.getTime() - 21 * DAY_MS + p * HOUR_MS);
    const s1 = `storm_s1_${String(p)}`;
    const baseProps = {
      schema_version: 1,
      first_seen_at: firstSeen.toISOString(),
    };

    events.push(
      makeFixtureEvent({
        occurredAt: firstSeen,
        insertId: `fix_storm_s1_start_${String(p)}`,
        siteKey: "ts-mc",
        source: "minecraft",
        event: "storm_session_started",
        distinctId: playerUuid,
        sessionId: s1,
        properties: baseProps,
      }),
      makeFixtureEvent({
        occurredAt: new Date(firstSeen.getTime() + 900_000),
        insertId: `fix_storm_s1_play_${String(p)}`,
        siteKey: "ts-mc",
        source: "minecraft",
        event: "storm_playtime_recorded",
        distinctId: playerUuid,
        sessionId: s1,
        properties: {
          ...baseProps,
          mode: p % 2 === 0 ? "search_and_destroy" : "survival",
          connected_ms: 1_800_000,
          active_ms: 1_500_000,
        },
      }),
      makeFixtureEvent({
        occurredAt: new Date(firstSeen.getTime() + 1_800_000),
        insertId: `fix_storm_s1_end_${String(p)}`,
        siteKey: "ts-mc",
        source: "minecraft",
        event: "storm_session_ended",
        distinctId: playerUuid,
        sessionId: s1,
        properties: {
          ...baseProps,
          connected_ms: 1_800_000,
          active_ms: 1_500_000,
        },
      }),
    );

    if (p <= 3) {
      events.push(
        makeFixtureEvent({
          occurredAt: new Date(firstSeen.getTime() + 7 * DAY_MS),
          insertId: `fix_storm_ret_${String(p)}`,
          siteKey: "ts-mc",
          source: "minecraft",
          event: "storm_feature_interacted",
          distinctId: playerUuid,
          sessionId: `storm_s2_${String(p)}`,
          properties: {
            ...baseProps,
            feature: "arena",
            action: "match_completed",
          },
        }),
      );
    }

    if (p <= 2) {
      events.push(
        makeFixtureEvent({
          occurredAt: new Date(now.getTime() - 2 * HOUR_MS),
          insertId: `fix_storm_recent_${String(p)}`,
          siteKey: "ts-mc",
          source: "minecraft",
          event: "storm_playtime_recorded",
          distinctId: playerUuid,
          sessionId: `storm_s3_${String(p)}`,
          properties: {
            ...baseProps,
            mode: "survival",
            connected_ms: 3_600_000,
            active_ms: 3_000_000,
          },
        }),
      );
    }
  }
  return events;
}

function buildStreambotEvents(now: Date): NormalizedEvent[] {
  const events: NormalizedEvent[] = [];
  for (let u = 1; u <= 4; u += 1) {
    const did = `sb_user_${String(u)}`;
    const t0 = now.getTime() - u * 4 * HOUR_MS;
    events.push(
      makeFixtureEvent({
        occurredAt: new Date(t0),
        insertId: `fix_sb_sign_${String(u)}`,
        siteKey: "streambot",
        source: "web",
        event: "streambot_web_signed_in",
        distinctId: did,
        host: "streambot.sjer.red",
        properties: { app: "streambot" },
      }),
      makeFixtureEvent({
        occurredAt: new Date(t0 + 60_000),
        insertId: `fix_sb_search_${String(u)}`,
        siteKey: "streambot",
        source: "web",
        event: "streambot_search_performed",
        distinctId: did,
        host: "streambot.sjer.red",
        properties: { app: "streambot" },
      }),
      makeFixtureEvent({
        occurredAt: new Date(t0 + 180_000),
        insertId: `fix_sb_play_${String(u)}`,
        siteKey: "streambot",
        source: "backend",
        event: "streambot_play_requested",
        distinctId: did,
        properties: {
          app: "streambot",
          surface: u % 2 === 0 ? "web" : "slash_command",
          placement: "queue",
          selection_kind: "track",
        },
      }),
    );
  }
  return events;
}

const FIXTURE_DISCORD_CHANNELS = [
  { id: "100000000000000001", name: "general", weight: 5 },
  { id: "100000000000000002", name: "minecraft-chat", weight: 8 },
  { id: "100000000000000003", name: "trading", weight: 3 },
  { id: "100000000000000004", name: "builds", weight: 2 },
  { id: "100000000000000005", name: "support", weight: 1 },
] as const;

/** Deterministic 90-day Discord archive fixture for the `tsmc` guild. */
async function seedDiscordArchiveFixture(
  repo: AnalyticsRepository,
  now: Date,
): Promise<void> {
  const totalDays = 90;
  const lastDayMs =
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) -
    DAY_MS;
  const dayAt = (index: number): string =>
    new Date(lastDayMs - (totalDays - 1 - index) * DAY_MS)
      .toISOString()
      .slice(0, 10);
  const snapshotId = "00000000-0000-4000-8000-000000000001";
  let memberCount = 640;
  const days = Array.from({ length: totalDays }, (_, index) => {
    const weekend = index % 7 === 5 || index % 7 === 6;
    const messages = 260 + ((index * 37) % 90) + (weekend ? 120 : 0);
    const joins = 2 + ((index * 5) % 6);
    const leaves = 1 + ((index * 3) % 4);
    memberCount += joins - leaves;
    return {
      day: dayAt(index),
      messages,
      joins,
      leaves,
      memberCount,
      authors: 24 + ((index * 7) % 14),
    };
  });
  for (let start = 0; start < totalDays; start += 31) {
    const chunk = days.slice(start, start + 31);
    const first = chunk[0];
    const last = chunk.at(-1);
    if (first === undefined || last === undefined) continue;
    const weightTotal = FIXTURE_DISCORD_CHANNELS.reduce(
      (acc, channel) => acc + channel.weight,
      0,
    );
    await repo.replaceDiscordArchiveDailyStats({
      guildKey: "tsmc",
      guildId: "1043751242649829436",
      snapshotId,
      rangeStartDay: first.day,
      rangeEndDay: last.day,
      guildDays: chunk.map((row) => ({
        day: row.day,
        messages: row.messages,
        activeAuthors: row.authors,
        newAuthors: Math.max(0, row.joins - 2),
        joins: row.joins,
        leaves: row.leaves,
        memberCount: row.memberCount,
        deletedMessages: Math.floor(row.messages / 40),
      })),
      channelDays: chunk.flatMap((row) =>
        FIXTURE_DISCORD_CHANNELS.map((channel) => ({
          day: row.day,
          channelId: channel.id,
          channelName: channel.name,
          parentId: null,
          messages: Math.floor((row.messages * channel.weight) / weightTotal),
          activeAuthors: Math.max(1, Math.floor(row.authors / channel.weight)),
        })),
      ),
      authorDays: chunk.flatMap((row) =>
        Array.from({ length: row.authors }, (_, author) => ({
          day: row.day,
          authorId: String(200_000_000_000_000_000n + BigInt(author)),
          messages: 1 + ((author * 11) % 20),
        })),
      ),
    });
  }
}

export async function seedAnalyticsFixture(
  repo: AnalyticsRepository,
  options: {
    readonly catalog?: ResolvedSitesCatalog;
    readonly now?: Date;
  } = {},
): Promise<{ readonly seededEvents: number; readonly seededSites: number }> {
  const now = options.now ?? new Date();
  const siteEntries: readonly SiteSpec[] =
    options.catalog !== undefined && options.catalog.sites.length > 0
      ? options.catalog.sites
      : FALLBACK_SITES;

  const seededSites = await repo.seedSites(
    siteEntries.map((site) => ({
      siteKey: site.key,
      hostname: site.hostname,
      aliases: site.aliases ?? [],
      writeToken: options.catalog?.projectToken ?? `fixture-token-${site.key}`,
    })),
  );

  const scoutBundles = Array.from({ length: 6 }, (_, idx) =>
    buildGuildLifecycle(idx + 1, now),
  );
  const allEvents = [
    ...siteEntries.flatMap((site, idx) => buildSiteWebEvents(site, idx, now)),
    ...buildAiReferralEvents(now),
    ...buildFrictionEvents(now),
    ...scoutBundles.flatMap((b) => b.events),
    ...buildStormEvents(now),
    ...buildStreambotEvents(now),
  ];

  await repo.ingestEvents(
    allEvents,
    scoutBundles.map((b) => b.action),
  );

  await repo.upsertPinterestSync({
    entities: [
      {
        entityType: "campaign",
        entityId: "pin_camp_scout_q4",
        name: "Scout for LoL — Ranked Match Reports Q4",
        status: "ACTIVE",
        objectiveType: "CONSIDERATION",
        utmCampaign: "scout-lol-ranked-q4",
        utmContent: "pin-match-report-v1",
      },
    ],
    dailyMetrics: Array.from({ length: 7 }, (_, d) => ({
      day: new Date(now.getTime() - d * DAY_MS).toISOString().slice(0, 10),
      entityType: "campaign" as const,
      entityId: "pin_camp_scout_q4",
      impressions: 4200 + d * 150,
      clicks: 95 + d * 4,
      outboundClicks: 72 + d * 3,
      spendMicros: 12_500_000 + d * 500_000,
      conversions: 2,
      ctr: 0.022,
      cpcMicros: 130_000,
    })),
  });

  await seedDiscordArchiveFixture(repo, now);

  return { seededEvents: allEvents.length, seededSites };
}
