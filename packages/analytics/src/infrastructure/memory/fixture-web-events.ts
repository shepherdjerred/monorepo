import type { NormalizedEvent } from "#domain/normalize.ts";
import { STORM_OWNER_PLAYER_UUID } from "#infrastructure/storm-exclusions.ts";
import { DAY_MS, HOUR_MS } from "#infrastructure/time-helpers.ts";

export type SiteSpec = {
  readonly key: string;
  readonly hostname: string;
  readonly aliases?: readonly string[] | undefined;
};

export const FALLBACK_SITES: readonly SiteSpec[] = [
  { key: "sjer-red", hostname: "sjer.red" },
  { key: "resume", hostname: "resume.sjer.red" },
  { key: "webring", hostname: "webring.sjer.red" },
  { key: "better-skill-capped", hostname: "better-skill-capped.com" },
  { key: "scout-prod", hostname: "scout-for-lol.com" },
  { key: "scout-beta", hostname: "beta.scout-for-lol.com" },
  { key: "ts-mc", hostname: "ts-mc.net" },
  { key: "ts-mc-docs", hostname: "docs.ts-mc.net" },
  { key: "glitter-boys-ppl", hostname: "ppl.glitter-boys.com" },
  { key: "cook", hostname: "cook.sjer.red" },
  { key: "stocks", hostname: "stocks.sjer.red" },
  {
    key: "landing-pages",
    hostname: "public.ts-mc.net",
    aliases: ["join.ts-mc.net"],
  },
  { key: "wiki", hostname: "wiki.sjer.red" },
  { key: "streambot", hostname: "streambot.sjer.red" },
];

export function makeFixtureEvent(
  overrides: Partial<NormalizedEvent> & {
    readonly occurredAt: Date;
    readonly siteKey: string;
    readonly event: string;
    readonly distinctId: string;
  },
): NormalizedEvent {
  return {
    id: crypto.randomUUID(),
    insertId: null,
    stage: "prod",
    source: "web",
    sessionId: null,
    host: null,
    pathname: null,
    referrerDomain: null,
    utmSource: null,
    utmMedium: null,
    utmCampaign: null,
    utmContent: null,
    guildId: null,
    countryCode: "US",
    city: "Seattle",
    browser: "Chrome",
    os: "macOS",
    deviceType: "desktop",
    lcpMs: null,
    inpMs: null,
    cls: null,
    fcpMs: null,
    dwellMs: null,
    maxScrollPct: null,
    properties: {},
    ...overrides,
  };
}

function pickGeo(idx: number) {
  if (idx % 4 === 0) return { countryCode: "CA", city: "Toronto" };
  if (idx % 4 === 1) return { countryCode: "GB", city: "London" };
  return { countryCode: "US", city: "Seattle" };
}

function pickDevice(idx: number) {
  if (idx % 3 === 0) {
    return { browser: "Firefox", os: "macOS", deviceType: "desktop" };
  }
  if (idx % 3 === 1) {
    return { browser: "Safari", os: "iOS", deviceType: "mobile" };
  }
  return { browser: "Chrome", os: "macOS", deviceType: "desktop" };
}

function buildWebVisit(options: {
  readonly site: SiteSpec;
  readonly siteIdx: number;
  readonly dayOffset: number;
  readonly visitIdx: number;
  readonly baseTime: number;
}): NormalizedEvent[] {
  const { site, siteIdx, dayOffset, visitIdx: v, baseTime } = options;
  const stage = site.key === "scout-beta" ? "beta" : "prod";
  const distinctId = `web_${site.key}_u${String((v + dayOffset) % 8)}`;
  const sessionId = `sess_${site.key}_d${String(dayOffset)}_u${String(v)}`;
  const occurredAt = new Date(baseTime - v * 60_000);
  const isPin = site.key === "scout-prod" && v % 3 === 0;
  const pathname = v % 3 === 0 ? "/" : v % 3 === 1 ? "/docs" : "/pricing";

  const pv = makeFixtureEvent({
    occurredAt,
    insertId: `fix_pv_${site.key}_${String(dayOffset)}_${String(v)}`,
    siteKey: site.key,
    stage,
    source: "web",
    event: "$pageview",
    distinctId,
    sessionId,
    host: site.hostname,
    pathname,
    referrerDomain: isPin
      ? "pinterest.com"
      : v % 2 === 0
        ? "google.com"
        : "reddit.com",
    utmSource: isPin ? "pinterest" : null,
    utmMedium: isPin ? "paid_social" : null,
    utmCampaign: isPin ? "scout-lol-ranked-q4" : null,
    utmContent: isPin ? "pin-match-report-v1" : null,
    ...pickGeo(v),
    ...pickDevice(v),
    dwellMs: 18_000 + v * 2500,
    maxScrollPct: 45 + ((v * 15) % 55),
    properties:
      site.key === "streambot" ? { app: "streambot", route: pathname } : {},
  });

  if (v !== 0) return [pv];
  return [
    pv,
    makeFixtureEvent({
      occurredAt: new Date(occurredAt.getTime() + 1500),
      insertId: `fix_wv_${site.key}_${String(dayOffset)}`,
      siteKey: site.key,
      stage,
      source: "web",
      event: "$web_vitals",
      distinctId,
      sessionId,
      host: site.hostname,
      pathname,
      lcpMs: 1100 + siteIdx * 80 + dayOffset * 30,
      inpMs: 65 + siteIdx * 5,
      cls: 0.03,
      fcpMs: 750 + siteIdx * 40,
    }),
  ];
}

export function buildSiteWebEvents(
  site: SiteSpec,
  siteIdx: number,
  now: Date,
): NormalizedEvent[] {
  const dailyBase = siteIdx === 4 ? 14 : siteIdx === 0 ? 10 : 4;
  const out: NormalizedEvent[] = [];
  for (let dayOffset = 0; dayOffset < 7; dayOffset += 1) {
    const baseTime = now.getTime() - dayOffset * DAY_MS - 2 * HOUR_MS;
    for (let visitIdx = 0; visitIdx < dailyBase; visitIdx += 1) {
      out.push(
        ...buildWebVisit({ site, siteIdx, dayOffset, visitIdx, baseTime }),
      );
    }
  }
  return out;
}

export function buildFrictionEvents(now: Date): NormalizedEvent[] {
  return Array.from({ length: 6 }, (_, i) =>
    makeFixtureEvent({
      occurredAt: new Date(now.getTime() - (i + 1) * 30 * 60_000),
      insertId: `fix_rage_${String(i)}`,
      siteKey: "scout-prod",
      host: "scout-for-lol.com",
      pathname: "/pricing",
      event: i < 4 ? "$rageclick" : "$dead_click",
      distinctId: `web_scout-prod_u${String(i % 3)}`,
      sessionId: `sess_scout-prod_d0_u${String(i % 3)}`,
      properties: {
        selector:
          i < 4
            ? "button[data-cta='install-discord']"
            : "div.tier-card > span.badge",
        click_count: 4,
      },
    }),
  );
}

type AiReferralFixtureSpec = {
  readonly id: string;
  readonly dayOffset: number;
  readonly siteKey: string;
  readonly host: string;
  readonly pathname: string;
  readonly distinctId: string;
  readonly sessionId: string;
  readonly referrerDomain: string | null;
  readonly utmSource: string | null;
};

const AI_REFERRAL_FIXTURES: readonly AiReferralFixtureSpec[] = [
  {
    id: "chatgpt_ref_1",
    dayOffset: 0,
    siteKey: "sjer-red",
    host: "sjer.red",
    pathname: "/blog/homelab",
    distinctId: "ai_u1",
    sessionId: "sess_ai_1",
    referrerDomain: "chatgpt.com",
    utmSource: null,
  },
  {
    id: "chatgpt_utm_1",
    dayOffset: 1,
    siteKey: "sjer-red",
    host: "sjer.red",
    pathname: "/blog/homelab",
    distinctId: "ai_u2",
    sessionId: "sess_ai_2",
    referrerDomain: null,
    utmSource: "chatgpt.com",
  },
  {
    id: "chatgpt_both_1",
    dayOffset: 1,
    siteKey: "scout-prod",
    host: "scout-for-lol.com",
    pathname: "/pricing",
    distinctId: "ai_u3",
    sessionId: "sess_ai_3",
    referrerDomain: "www.chatgpt.com",
    utmSource: "chatgpt.com",
  },
  {
    id: "perplexity_ref_1",
    dayOffset: 2,
    siteKey: "ts-mc-docs",
    host: "docs.ts-mc.net",
    pathname: "/getting-started",
    distinctId: "ai_u4",
    sessionId: "sess_ai_4",
    referrerDomain: "perplexity.ai",
    utmSource: null,
  },
  {
    id: "perplexity_ref_2",
    dayOffset: 0,
    siteKey: "sjer-red",
    host: "sjer.red",
    pathname: "/blog/kubernetes",
    distinctId: "ai_u5",
    sessionId: "sess_ai_5",
    referrerDomain: "perplexity.ai",
    utmSource: null,
  },
  {
    id: "claude_ref_1",
    dayOffset: 2,
    siteKey: "sjer-red",
    host: "sjer.red",
    pathname: "/blog/typescript",
    distinctId: "ai_u6",
    sessionId: "sess_ai_6",
    referrerDomain: "claude.ai",
    utmSource: null,
  },
  {
    id: "gemini_ref_1",
    dayOffset: 3,
    siteKey: "sjer-red",
    host: "sjer.red",
    pathname: "/",
    distinctId: "ai_u7",
    sessionId: "sess_ai_7",
    referrerDomain: "gemini.google.com",
    utmSource: null,
  },
];

export function buildAiReferralEvents(now: Date): NormalizedEvent[] {
  return AI_REFERRAL_FIXTURES.map((spec, idx) =>
    makeFixtureEvent({
      occurredAt: new Date(
        now.getTime() - spec.dayOffset * DAY_MS - (idx + 1) * 15 * 60_000,
      ),
      insertId: `fix_ai_${spec.id}`,
      siteKey: spec.siteKey,
      host: spec.host,
      pathname: spec.pathname,
      event: "$pageview",
      distinctId: spec.distinctId,
      sessionId: spec.sessionId,
      referrerDomain: spec.referrerDomain,
      utmSource: spec.utmSource,
      dwellMs: 24_000 + idx * 3000,
      maxScrollPct: 65,
    }),
  );
}

/** One human and the server owner, each first seen at `firstSeen` with a session then and at `recent`. */
export function stormOwnerAndHumanSessions(
  firstSeen: Date,
  recent: Date,
): NormalizedEvent[] {
  return ["11111111-1111-4111-8111-111111111111", STORM_OWNER_PLAYER_UUID]
    .flatMap((uuid) =>
      [firstSeen, recent].map((occurredAt) => ({ uuid, occurredAt })),
    )
    .map(({ uuid, occurredAt }) =>
      makeFixtureEvent({
        occurredAt,
        siteKey: "ts-mc",
        source: "minecraft",
        event: "storm_session_started",
        distinctId: `the-storm:prod:player:${uuid}`,
        sessionId: `${uuid}-${occurredAt.toISOString()}`,
        properties: { first_seen_at: firstSeen.toISOString() },
      }),
    );
}
