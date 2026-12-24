import type { AnalyticsFacet } from "@shepherdjerred/ops-model/facets.ts";
import type {
  DashboardTableCell,
  OpsFacetInput,
  OverviewInput,
  OverviewOutput,
} from "#shared/contract.ts";
import { OPS_FUNNEL_DEFINITIONS } from "#shared/dashboards.ts";
import {
  filterWindowEvents,
  resolvePersonId,
  type InMemoryStore,
  type StoredEvent,
} from "./in-memory-store.ts";
import type { WebsiteBreakdownTables } from "#infrastructure/repository.ts";
import { isExcludedStormDistinctId } from "#infrastructure/storm-exclusions.ts";
import {
  DAY_MS,
  HOUR_MS,
  percentile,
  utcDayStrings,
} from "#infrastructure/time-helpers.ts";

type SiteAccum = {
  siteKey: string;
  hostname: string;
  pageviews24h: number;
  pageviewsWindow: number;
  visitors24h: Set<string>;
  visitorsWindow: Set<string>;
  sessionsWindow: Set<string>;
  byDay: Map<string, number>;
  lcps: number[];
  inps: number[];
  clss: number[];
  rageclicks24h: number;
  deadClicks24h: number;
  exceptions24h: number;
};

type OverviewAccumState = {
  readonly pagesMap: Map<
    string,
    {
      siteKey: string;
      host: string;
      pathname: string;
      pageviews: number;
      visitors: Set<string>;
    }
  >;
  readonly referrersMap: Map<
    string,
    { domain: string; pageviews: number; visitors: Set<string> }
  >;
};

function createSiteAccum(siteKey: string, hostname: string): SiteAccum {
  return {
    siteKey,
    hostname,
    pageviews24h: 0,
    pageviewsWindow: 0,
    visitors24h: new Set(),
    visitorsWindow: new Set(),
    sessionsWindow: new Set(),
    byDay: new Map(),
    lcps: [],
    inps: [],
    clss: [],
    rageclicks24h: 0,
    deadClicks24h: 0,
    exceptions24h: 0,
  };
}

function recordPageview(
  ev: StoredEvent,
  pid: string,
  is24h: boolean,
  ctx: { readonly row: SiteAccum; readonly state: OverviewAccumState },
): void {
  const { row, state } = ctx;
  row.pageviewsWindow += 1;
  row.visitorsWindow.add(pid);
  const day = ev.occurredAt.toISOString().slice(0, 10);
  row.byDay.set(day, (row.byDay.get(day) ?? 0) + 1);
  if (is24h) {
    row.pageviews24h += 1;
    row.visitors24h.add(pid);
  }
  const host = ev.host ?? row.hostname;
  const pathname = ev.pathname ?? "/";
  const pKey = `${ev.siteKey}\u0000${host}\u0000${pathname}`;
  const page = state.pagesMap.get(pKey) ?? {
    siteKey: ev.siteKey,
    host,
    pathname,
    pageviews: 0,
    visitors: new Set<string>(),
  };
  page.pageviews += 1;
  page.visitors.add(pid);
  state.pagesMap.set(pKey, page);

  if (ev.referrerDomain !== null && ev.referrerDomain !== "$direct") {
    const ref = state.referrersMap.get(ev.referrerDomain) ?? {
      domain: ev.referrerDomain,
      pageviews: 0,
      visitors: new Set<string>(),
    };
    ref.pageviews += 1;
    ref.visitors.add(pid);
    state.referrersMap.set(ev.referrerDomain, ref);
  }
}

function recordOverviewEvent(
  ev: StoredEvent,
  pid: string,
  is24h: boolean,
  ctx: { readonly row: SiteAccum; readonly state: OverviewAccumState },
): void {
  switch (ev.event) {
    case "$pageview":
      recordPageview(ev, pid, is24h, ctx);
      break;
    case "$web_vitals":
      if (ev.lcpMs !== null) ctx.row.lcps.push(ev.lcpMs);
      if (ev.inpMs !== null) ctx.row.inps.push(ev.inpMs);
      if (ev.cls !== null) ctx.row.clss.push(ev.cls);
      break;
    case "$rageclick":
      if (is24h) ctx.row.rageclicks24h += 1;
      break;
    case "$dead_click":
      if (is24h) ctx.row.deadClicks24h += 1;
      break;
    case "$exception":
      if (is24h) ctx.row.exceptions24h += 1;
      break;
    default:
      break;
  }
}

export function inMemoryOverview(
  store: InMemoryStore,
  input: OverviewInput,
  now = new Date(),
): OverviewOutput {
  const buckets = utcDayStrings(input.days, now);
  const start = new Date(
    `${buckets[0] ?? now.toISOString().slice(0, 10)}T00:00:00.000Z`,
  );
  const cutoff24h = new Date(now.getTime() - 24 * HOUR_MS);
  const windowEvents = filterWindowEvents(store, {
    start,
    end: now,
    stage: input.stage,
  });

  const siteMap = new Map<string, SiteAccum>();
  for (const site of store.sites.values()) {
    siteMap.set(site.siteKey, createSiteAccum(site.siteKey, site.hostname));
  }

  const state: OverviewAccumState = {
    pagesMap: new Map(),
    referrersMap: new Map(),
  };
  const globalVisitors24h = new Set<string>();
  const globalVisitorsWindow = new Set<string>();
  const globalSessionsWindow = new Set<string>();
  let events24h = 0;

  for (const ev of windowEvents) {
    const is24h = ev.occurredAt >= cutoff24h;
    const pid = resolvePersonId(store, ev.distinctId);
    if (is24h) events24h += 1;
    let row = siteMap.get(ev.siteKey);
    if (row === undefined) {
      row = createSiteAccum(ev.siteKey, ev.host ?? ev.siteKey);
      siteMap.set(ev.siteKey, row);
    }
    if (ev.sessionId !== null) {
      row.sessionsWindow.add(ev.sessionId);
      globalSessionsWindow.add(ev.sessionId);
    }
    if (ev.event === "$pageview") {
      globalVisitorsWindow.add(pid);
      if (is24h) globalVisitors24h.add(pid);
    }
    recordOverviewEvent(ev, pid, is24h, { row, state });
  }

  const siteRows = [...siteMap.values()]
    .map((r) => ({
      siteKey: r.siteKey,
      hostname: r.hostname,
      pageviews24h: r.pageviews24h,
      pageviewsWindow: r.pageviewsWindow,
      uniqueVisitors24h: r.visitors24h.size,
      uniqueVisitorsWindow: r.visitorsWindow.size,
      sessionsWindow: r.sessionsWindow.size,
      dailySeries: buckets.map((day) => r.byDay.get(day) ?? 0),
      p75LcpMs: percentile(r.lcps, 0.75),
      p75InpMs: percentile(r.inps, 0.75),
      p75Cls: percentile(r.clss, 0.75),
      rageclicks24h: r.rageclicks24h,
      deadClicks24h: r.deadClicks24h,
      exceptions24h: r.exceptions24h,
    }))
    .sort(
      (a, b) =>
        b.pageviewsWindow - a.pageviewsWindow ||
        b.uniqueVisitorsWindow - a.uniqueVisitorsWindow ||
        a.siteKey.localeCompare(b.siteKey),
    );

  return {
    windowDays: input.days,
    generatedAt: now.toISOString(),
    totals: {
      events24h,
      eventsWindow: windowEvents.length,
      pageviews24h: siteRows.reduce((s, r) => s + r.pageviews24h, 0),
      pageviewsWindow: siteRows.reduce((s, r) => s + r.pageviewsWindow, 0),
      uniqueVisitors24h: globalVisitors24h.size,
      uniqueVisitorsWindow: globalVisitorsWindow.size,
      sessionsWindow: globalSessionsWindow.size,
      rageclicks24h: siteRows.reduce((s, r) => s + r.rageclicks24h, 0),
      deadClicks24h: siteRows.reduce((s, r) => s + r.deadClicks24h, 0),
      exceptions24h: siteRows.reduce((s, r) => s + r.exceptions24h, 0),
    },
    dailyBuckets: buckets,
    sites: siteRows,
    topPages: [...state.pagesMap.values()]
      .map((p) => ({
        siteKey: p.siteKey,
        host: p.host,
        pathname: p.pathname,
        pageviews: p.pageviews,
        uniqueVisitors: p.visitors.size,
      }))
      .sort((a, b) => b.pageviews - a.pageviews)
      .slice(0, 20),
    topReferrers: [...state.referrersMap.values()]
      .map((r) => ({
        domain: r.domain,
        pageviews: r.pageviews,
        uniqueVisitors: r.visitors.size,
      }))
      .sort((a, b) => b.pageviews - a.pageviews)
      .slice(0, 15),
  };
}

function collectOpsFacetBreakdown(
  store: InMemoryStore,
  windowEvents: readonly StoredEvent[],
  cutoff24h: Date,
): {
  readonly funnelCounts: Map<string, { count24h: number; count7d: number }>;
  readonly topPages24h: { host: string; path: string; pageviews24h: number }[];
  readonly topReferrers24h: { referrer: string; pageviews24h: number }[];
} {
  const funnelCounts = new Map<string, { count24h: number; count7d: number }>();
  const pages = new Map<
    string,
    { host: string; path: string; pageviews24h: number }
  >();
  const refs = new Map<string, number>();

  for (const ev of windowEvents) {
    const is24h = ev.occurredAt >= cutoff24h;
    const fc = funnelCounts.get(ev.event) ?? { count24h: 0, count7d: 0 };
    fc.count7d += 1;
    if (is24h) fc.count24h += 1;
    funnelCounts.set(ev.event, fc);

    if (!is24h || ev.event !== "$pageview") continue;
    const host = ev.host ?? store.sites.get(ev.siteKey)?.hostname ?? "(none)";
    const path = ev.pathname ?? "/";
    const pKey = `${host}\u0000${path}`;
    const p = pages.get(pKey) ?? { host, path, pageviews24h: 0 };
    p.pageviews24h += 1;
    pages.set(pKey, p);
    if (
      ev.referrerDomain !== null &&
      ev.referrerDomain !== "" &&
      ev.referrerDomain !== "$direct"
    ) {
      refs.set(ev.referrerDomain, (refs.get(ev.referrerDomain) ?? 0) + 1);
    }
  }

  return {
    funnelCounts,
    topPages24h: [...pages.values()]
      .sort((a, b) => b.pageviews24h - a.pageviews24h)
      .slice(0, 20),
    topReferrers24h: [...refs.entries()]
      .map(([referrer, pageviews24h]) => ({ referrer, pageviews24h }))
      .sort((a, b) => b.pageviews24h - a.pageviews24h)
      .slice(0, 15),
  };
}

export function inMemoryOpsFacet(
  store: InMemoryStore,
  input?: OpsFacetInput,
  now = new Date(),
): AnalyticsFacet {
  const days7 = utcDayStrings(7, now);
  const start7d = new Date(
    `${days7[0] ?? now.toISOString().slice(0, 10)}T00:00:00.000Z`,
  );
  const cutoff24h = new Date(now.getTime() - 24 * HOUR_MS);
  const window = { start: start7d, end: now, stage: "prod" };
  const windowEvents = filterWindowEvents(store, window).filter(
    (ev) => !isExcludedStormDistinctId(ev.distinctId),
  );

  const overview = inMemoryOverview(store, { days: 7, stage: "prod" }, now);
  const { funnelCounts, topPages24h, topReferrers24h } =
    collectOpsFacetBreakdown(store, windowEvents, cutoff24h);

  const seen = new Set<string>();
  const facetSites: AnalyticsFacet["sites"] = overview.sites.map((s) => {
    seen.add(s.siteKey);
    seen.add(s.hostname);
    return {
      siteKey: s.siteKey === "unknown" ? null : s.siteKey,
      host: s.hostname,
      pageviews24h: s.pageviews24h,
      dau24h: s.uniqueVisitors24h,
      wau7d: s.uniqueVisitorsWindow,
      dailySeries7d:
        s.dailySeries.length === 7 ? s.dailySeries : [0, 0, 0, 0, 0, 0, 0],
      p75LcpMs: s.p75LcpMs,
      p75InpMs: s.p75InpMs,
      exceptions24h: s.exceptions24h,
      rageclicks24h: s.rageclicks24h,
    };
  });

  for (const reqKey of input?.siteKeys ?? []) {
    if (!seen.has(reqKey)) {
      seen.add(reqKey);
      facetSites.push({
        siteKey: reqKey,
        host: reqKey,
        pageviews24h: 0,
        dau24h: 0,
        wau7d: 0,
        dailySeries7d: [0, 0, 0, 0, 0, 0, 0],
        p75LcpMs: null,
        p75InpMs: null,
        exceptions24h: 0,
        rageclicks24h: 0,
      });
    }
  }

  facetSites.sort(
    (a, b) =>
      b.pageviews24h - a.pageviews24h ||
      b.wau7d - a.wau7d ||
      a.host.localeCompare(b.host),
  );

  return {
    totalPageviews24h: facetSites.reduce((s, r) => s + r.pageviews24h, 0),
    totalDau24h: facetSites.reduce((s, r) => s + r.dau24h, 0),
    totalWau7d: facetSites.reduce((s, r) => s + r.wau7d, 0),
    totalExceptions24h: facetSites.reduce((s, r) => s + r.exceptions24h, 0),
    sites: facetSites,
    topPages: topPages24h,
    topReferrers: topReferrers24h,
    funnels: OPS_FUNNEL_DEFINITIONS.map((def) => ({
      id: def.id,
      name: def.name,
      steps: def.steps.map((step) => {
        const c = funnelCounts.get(step.event);
        return {
          label: step.label,
          count24h: c?.count24h ?? 0,
          count7d: c?.count7d ?? 0,
        };
      }),
    })),
  };
}

export function inMemoryWebsiteBreakdowns(
  store: InMemoryStore,
  options: {
    readonly days: number;
    readonly siteKey: string | undefined;
    readonly stage: string;
    readonly now: Date;
  },
): WebsiteBreakdownTables {
  const start = new Date(options.now.getTime() - options.days * DAY_MS);
  const pageviews = filterWindowEvents(store, {
    start,
    end: options.now,
    siteKey: options.siteKey,
    stage: options.stage,
  }).filter((e) => e.event === "$pageview");

  const locMap = new Map<
    string,
    { visitors: Set<string>; pageviews: number }
  >();
  const browserMap = new Map<
    string,
    {
      browser: string;
      os: string;
      deviceType: string;
      visitors: Set<string>;
      pageviews: number;
    }
  >();

  for (const ev of pageviews) {
    const pid = resolvePersonId(store, ev.distinctId);
    const cc = ev.countryCode ?? "Unknown";
    const loc = locMap.get(cc) ?? { visitors: new Set(), pageviews: 0 };
    loc.visitors.add(pid);
    loc.pageviews += 1;
    locMap.set(cc, loc);

    const browser = ev.browser ?? "Unknown";
    const os = ev.os ?? "Unknown";
    const deviceType = ev.deviceType ?? "desktop";
    const bKey = `${browser}\u0000${os}\u0000${deviceType}`;
    const b = browserMap.get(bKey) ?? {
      browser,
      os,
      deviceType,
      visitors: new Set(),
      pageviews: 0,
    };
    b.visitors.add(pid);
    b.pageviews += 1;
    browserMap.set(bKey, b);
  }

  const locations: Readonly<Record<string, DashboardTableCell>>[] = [
    ...locMap.entries(),
  ]
    .map(([countryCode, v]) => ({
      countryCode,
      visitors: v.visitors.size,
      pageviews: v.pageviews,
    }))
    .sort((a, b) => b.visitors - a.visitors)
    .slice(0, 25);

  const browsers: Readonly<Record<string, DashboardTableCell>>[] = [
    ...browserMap.values(),
  ]
    .map((v) => ({
      browser: v.browser,
      os: v.os,
      deviceType: v.deviceType,
      visitors: v.visitors.size,
      pageviews: v.pageviews,
    }))
    .sort((a, b) => b.visitors - a.visitors)
    .slice(0, 25);

  return { locations, browsers };
}
