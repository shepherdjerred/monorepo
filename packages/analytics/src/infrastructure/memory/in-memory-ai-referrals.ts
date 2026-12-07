import {
  classifyAiReferrer,
  type AiReferrerClassification,
} from "#domain/ai-referrers.ts";
import type { AiReferralsInput, AiReferralsOutput } from "#shared/contract.ts";
import {
  filterWindowEvents,
  resolvePersonId,
  type InMemoryStore,
  type StoredEvent,
} from "./in-memory-store.ts";
import { utcDayStrings } from "#infrastructure/time-helpers.ts";

type ProviderAccum = {
  readonly provider: string;
  readonly label: string;
  pageviews: number;
  readonly visitors: Set<string>;
  readonly sessions: Set<string>;
  matchedByReferrer: number;
  matchedByUtm: number;
};

type SiteAccum = {
  readonly siteKey: string;
  pageviews: number;
  readonly visitors: Set<string>;
  readonly sessions: Set<string>;
  readonly providerCounts: Map<string, number>;
};

type LandingPageAccum = {
  readonly siteKey: string;
  readonly host: string;
  readonly pathname: string;
  readonly provider: string;
  pageviews: number;
  readonly visitors: Set<string>;
};

type DailyAccum = {
  pageviews: number;
  readonly visitors: Set<string>;
};

type AiReferralAccumulators = {
  readonly visitors: Set<string>;
  readonly sessions: Set<string>;
  readonly byProvider: Map<string, ProviderAccum>;
  readonly bySite: Map<string, SiteAccum>;
  readonly byPage: Map<string, LandingPageAccum>;
  readonly byDay: Map<string, DailyAccum>;
};

function recordMatchedPageview(
  ev: StoredEvent,
  pid: string,
  match: AiReferrerClassification,
  acc: AiReferralAccumulators,
): void {
  acc.visitors.add(pid);
  if (ev.sessionId !== null) acc.sessions.add(ev.sessionId);

  const prov = acc.byProvider.get(match.provider) ?? {
    provider: match.provider,
    label: match.label,
    pageviews: 0,
    visitors: new Set<string>(),
    sessions: new Set<string>(),
    matchedByReferrer: 0,
    matchedByUtm: 0,
  };
  prov.pageviews += 1;
  prov.visitors.add(pid);
  if (ev.sessionId !== null) prov.sessions.add(ev.sessionId);
  if (match.matchedBy === "referrer" || match.matchedBy === "both") {
    prov.matchedByReferrer += 1;
  }
  if (match.matchedBy === "utm" || match.matchedBy === "both") {
    prov.matchedByUtm += 1;
  }
  acc.byProvider.set(match.provider, prov);

  const site = acc.bySite.get(ev.siteKey) ?? {
    siteKey: ev.siteKey,
    pageviews: 0,
    visitors: new Set<string>(),
    sessions: new Set<string>(),
    providerCounts: new Map<string, number>(),
  };
  site.pageviews += 1;
  site.visitors.add(pid);
  if (ev.sessionId !== null) site.sessions.add(ev.sessionId);
  site.providerCounts.set(
    match.provider,
    (site.providerCounts.get(match.provider) ?? 0) + 1,
  );
  acc.bySite.set(ev.siteKey, site);

  const host = ev.host ?? ev.siteKey;
  const pathname = ev.pathname ?? "/";
  const pageKey = `${ev.siteKey}\u0000${host}\u0000${pathname}\u0000${match.provider}`;
  const page = acc.byPage.get(pageKey) ?? {
    siteKey: ev.siteKey,
    host,
    pathname,
    provider: match.provider,
    pageviews: 0,
    visitors: new Set<string>(),
  };
  page.pageviews += 1;
  page.visitors.add(pid);
  acc.byPage.set(pageKey, page);

  const day = ev.occurredAt.toISOString().slice(0, 10);
  const daily = acc.byDay.get(day) ?? {
    pageviews: 0,
    visitors: new Set<string>(),
  };
  daily.pageviews += 1;
  daily.visitors.add(pid);
  acc.byDay.set(day, daily);
}

function pickTopProvider(
  providerCounts: ReadonlyMap<string, number>,
): string | null {
  let bestProvider: string | null = null;
  let bestCount = -1;
  for (const [provider, count] of providerCounts.entries()) {
    if (
      count > bestCount ||
      (count === bestCount &&
        bestProvider !== null &&
        provider.localeCompare(bestProvider) < 0)
    ) {
      bestProvider = provider;
      bestCount = count;
    }
  }
  return bestProvider;
}

export function inMemoryAiReferrals(
  store: InMemoryStore,
  input: AiReferralsInput,
  now = new Date(),
): AiReferralsOutput {
  const buckets = utcDayStrings(input.days, now);
  const start = new Date(
    `${buckets[0] ?? now.toISOString().slice(0, 10)}T00:00:00.000Z`,
  );
  const pageviews = filterWindowEvents(store, {
    start,
    end: now,
    siteKey: input.siteKey,
    stage: input.stage,
  }).filter((ev) => ev.event === "$pageview");

  const acc: AiReferralAccumulators = {
    visitors: new Set(),
    sessions: new Set(),
    byProvider: new Map(),
    bySite: new Map(),
    byPage: new Map(),
    byDay: new Map(),
  };

  let aiPageviews = 0;
  for (const ev of pageviews) {
    const match = classifyAiReferrer(ev.referrerDomain, ev.utmSource);
    if (match === null) continue;
    aiPageviews += 1;
    recordMatchedPageview(
      ev,
      resolvePersonId(store, ev.distinctId),
      match,
      acc,
    );
  }

  const totalPageviews = pageviews.length;
  const sharePercent =
    totalPageviews > 0
      ? Math.round((aiPageviews / totalPageviews) * 10_000) / 100
      : 0;

  return {
    windowDays: input.days,
    generatedAt: now.toISOString(),
    summary: {
      pageviews: aiPageviews,
      uniqueVisitors: acc.visitors.size,
      sessions: acc.sessions.size,
      totalPageviews,
      sharePercent,
    },
    byProvider: [...acc.byProvider.values()]
      .map((p) => ({
        provider: p.provider,
        label: p.label,
        pageviews: p.pageviews,
        uniqueVisitors: p.visitors.size,
        sessions: p.sessions.size,
        matchedByReferrer: p.matchedByReferrer,
        matchedByUtm: p.matchedByUtm,
      }))
      .sort(
        (a, b) =>
          b.pageviews - a.pageviews ||
          b.uniqueVisitors - a.uniqueVisitors ||
          a.provider.localeCompare(b.provider),
      ),
    bySite: [...acc.bySite.values()]
      .map((s) => ({
        siteKey: s.siteKey,
        pageviews: s.pageviews,
        uniqueVisitors: s.visitors.size,
        sessions: s.sessions.size,
        topProvider: pickTopProvider(s.providerCounts),
      }))
      .sort(
        (a, b) =>
          b.pageviews - a.pageviews ||
          b.uniqueVisitors - a.uniqueVisitors ||
          a.siteKey.localeCompare(b.siteKey),
      ),
    topLandingPages: [...acc.byPage.values()]
      .map((p) => ({
        siteKey: p.siteKey,
        host: p.host,
        pathname: p.pathname,
        provider: p.provider,
        pageviews: p.pageviews,
        uniqueVisitors: p.visitors.size,
      }))
      .sort(
        (a, b) =>
          b.pageviews - a.pageviews ||
          b.uniqueVisitors - a.uniqueVisitors ||
          a.siteKey.localeCompare(b.siteKey) ||
          a.pathname.localeCompare(b.pathname) ||
          a.provider.localeCompare(b.provider),
      )
      .slice(0, input.limit),
    daily: buckets.map((day) => {
      const entry = acc.byDay.get(day);
      return {
        day,
        pageviews: entry?.pageviews ?? 0,
        uniqueVisitors: entry?.visitors.size ?? 0,
      };
    }),
  };
}
