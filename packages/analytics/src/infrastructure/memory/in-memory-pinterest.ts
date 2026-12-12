import type {
  PinterestAttributionInput,
  PinterestAttributionOutput,
} from "#shared/ingest-contract.ts";
import { filterWindowEvents, type InMemoryStore } from "./in-memory-store.ts";
import { utcDayStrings } from "#infrastructure/time-helpers.ts";

type DailyBucket = {
  impressions: number;
  clicks: number;
  outboundClicks: number;
  spendMicros: number;
  sessions: Set<string>;
  getStartedClicks: number;
};

type CampaignMetricAgg = {
  impressions: number;
  clicks: number;
  outboundClicks: number;
  spendMicros: number;
  conversions: number;
};

type UtmOutcomeAgg = {
  sessions: Set<string>;
  pageviews: number;
  getStartedClicks: number;
};

function aggregatePinterestMetrics(
  store: InMemoryStore,
  range: { readonly startDay: string; readonly endDay: string },
  campaignId: string | undefined,
  dailyMap: Map<string, DailyBucket>,
): Map<string, CampaignMetricAgg> {
  const byCampaign = new Map<string, CampaignMetricAgg>();
  for (const m of store.pinterestMetrics.values()) {
    if (
      m.entityType !== "campaign" ||
      m.day < range.startDay ||
      m.day > range.endDay
    )
      continue;
    if (campaignId !== undefined && m.entityId !== campaignId) continue;
    if (!store.pinterestEntities.has(`campaign\u0000${m.entityId}`)) continue;
    const agg = byCampaign.get(m.entityId) ?? {
      impressions: 0,
      clicks: 0,
      outboundClicks: 0,
      spendMicros: 0,
      conversions: 0,
    };
    agg.impressions += m.impressions;
    agg.clicks += m.clicks;
    agg.outboundClicks += m.outboundClicks;
    agg.spendMicros += m.spendMicros;
    agg.conversions += m.conversions;
    byCampaign.set(m.entityId, agg);

    const d = dailyMap.get(m.day);
    if (d !== undefined) {
      d.impressions += m.impressions;
      d.clicks += m.clicks;
      d.outboundClicks += m.outboundClicks;
      d.spendMicros += m.spendMicros;
    }
  }
  return byCampaign;
}

function aggregateUtmOutcomes(options: {
  readonly store: InMemoryStore;
  readonly start: Date;
  readonly now: Date;
  readonly dailyMap: Map<string, DailyBucket>;
  readonly input: PinterestAttributionInput;
  readonly campaigns: readonly {
    readonly utmCampaign?: string | null | undefined;
  }[];
}): {
  readonly utmMap: Map<string, UtmOutcomeAgg>;
  readonly total: UtmOutcomeAgg;
} {
  const { store, start, now, dailyMap, input, campaigns } = options;
  const utmMap = new Map<string, UtmOutcomeAgg>();
  const total: UtmOutcomeAgg = {
    sessions: new Set(),
    pageviews: 0,
    getStartedClicks: 0,
  };
  const campaignUtms = new Set(
    campaigns
      .map((campaign) => campaign.utmCampaign)
      .filter((utm) => utm != null),
  );
  const eventsInWindow = filterWindowEvents(store, {
    start,
    end: now,
    stage: "prod",
    siteKey: input.siteKey,
  }).filter(
    (e) =>
      e.utmSource?.trim().toLowerCase() === "pinterest" &&
      (input.campaignId === undefined ||
        (e.utmCampaign !== null && campaignUtms.has(e.utmCampaign))),
  );

  for (const ev of eventsInWindow) {
    const utm = ev.utmCampaign;
    const day = ev.occurredAt.toISOString().slice(0, 10);
    const bucket = (utm === null ? undefined : utmMap.get(utm)) ?? {
      sessions: new Set<string>(),
      pageviews: 0,
      getStartedClicks: 0,
    };
    const d = dailyMap.get(day);
    if (ev.sessionId !== null) {
      bucket.sessions.add(ev.sessionId);
      total.sessions.add(ev.sessionId);
      d?.sessions.add(ev.sessionId);
    }
    switch (ev.event) {
      case "$pageview":
        bucket.pageviews += 1;
        total.pageviews += 1;
        break;
      case "get_started_click":
        bucket.getStartedClicks += 1;
        total.getStartedClicks += 1;
        if (d !== undefined) d.getStartedClicks += 1;
        break;
      default:
        break;
    }
    if (utm !== null) utmMap.set(utm, bucket);
  }
  return { utmMap, total };
}

export function inMemoryPinterestAttribution(
  store: InMemoryStore,
  input: PinterestAttributionInput,
  now = new Date(),
): PinterestAttributionOutput {
  const days = utcDayStrings(input.days, now);
  const startDay = days[0] ?? now.toISOString().slice(0, 10);
  const start = new Date(`${startDay}T00:00:00.000Z`);

  const campaigns = [...store.pinterestEntities.values()].filter(
    (e) =>
      e.entityType === "campaign" &&
      (input.campaignId === undefined || e.entityId === input.campaignId),
  );

  const dailyMap = new Map<string, DailyBucket>(
    days.map((day) => [
      day,
      {
        impressions: 0,
        clicks: 0,
        outboundClicks: 0,
        spendMicros: 0,
        sessions: new Set<string>(),
        getStartedClicks: 0,
      },
    ]),
  );

  const metricsByCampaign = aggregatePinterestMetrics(
    store,
    { startDay, endDay: now.toISOString().slice(0, 10) },
    input.campaignId,
    dailyMap,
  );
  const { utmMap, total } = aggregateUtmOutcomes({
    store,
    start,
    now,
    dailyMap,
    input,
    campaigns,
  });

  const campaignRows = campaigns
    .map((c) => {
      const m = metricsByCampaign.get(c.entityId) ?? {
        impressions: 0,
        clicks: 0,
        outboundClicks: 0,
        spendMicros: 0,
        conversions: 0,
      };
      const utmKey = c.utmCampaign ?? null;
      const attr = utmKey === null ? undefined : utmMap.get(utmKey);
      const spendUsd = m.spendMicros / 1_000_000;
      return {
        entityId: c.entityId,
        name: c.name,
        status: c.status,
        utmCampaign: utmKey,
        impressions: m.impressions,
        clicks: m.clicks,
        outboundClicks: m.outboundClicks,
        spendUsd,
        conversions: m.conversions,
        ctr: m.impressions === 0 ? null : m.clicks / m.impressions,
        cpcUsd: m.clicks === 0 ? null : spendUsd / m.clicks,
        sessions: attr?.sessions.size ?? 0,
        pageviews: attr?.pageviews ?? 0,
        getStartedClicks: attr?.getStartedClicks ?? 0,
        trafficAvailable: utmKey !== null,
        guildInstalls: 0,
        costPerInstallUsd: null,
      };
    })
    .sort((a, b) => b.spendUsd - a.spendUsd);

  const totalClicks = campaignRows.reduce((s, r) => s + r.clicks, 0);
  const totalSpendUsd = campaignRows.reduce((s, r) => s + r.spendUsd, 0);
  const hasCampaignMapping =
    input.campaignId === undefined ||
    campaigns.some((campaign) => campaign.utmCampaign != null);
  let observedInstalls = 0;
  for (const event of filterWindowEvents(store, {
    start,
    end: now,
    stage: "prod",
    siteKey: input.siteKey,
  })) {
    if (
      event.siteKey !== "scout-prod" ||
      event.source !== "scout-backend" ||
      event.event !== "guild_install_attributed" ||
      event.utmSource !== "pinterest" ||
      event.properties["pinterest_attribution_version"] !== 1 ||
      (input.campaignId !== undefined &&
        !campaigns.some(
          (campaign) =>
            campaign.utmCampaign != null &&
            campaign.utmCampaign === event.utmCampaign,
        ))
    )
      continue;
    observedInstalls += 1;
  }

  return {
    windowDays: input.days,
    adMetricsScope: input.campaignId === undefined ? "account" : "campaign",
    trafficSiteKey: input.siteKey ?? null,
    installAttributionAvailable: false,
    observedScoutPinterestInstalls:
      input.campaignId === undefined
        ? {
            total: observedInstalls,
          }
        : null,
    summary: {
      impressions: campaignRows.reduce((s, r) => s + r.impressions, 0),
      clicks: totalClicks,
      outboundClicks: campaignRows.reduce((s, r) => s + r.outboundClicks, 0),
      spendUsd: totalSpendUsd,
      sessions: total.sessions.size,
      getStartedClicks: total.getStartedClicks,
      trafficAvailable: hasCampaignMapping,
      guildInstalls: 0,
      blendedCpcUsd: totalClicks === 0 ? null : totalSpendUsd / totalClicks,
      blendedCpiUsd: null,
    },
    campaigns: campaignRows,
    daily: days.map((day) => {
      const d = dailyMap.get(day);
      return {
        day,
        impressions: d?.impressions ?? 0,
        clicks: d?.clicks ?? 0,
        outboundClicks: d?.outboundClicks ?? 0,
        spendUsd: (d?.spendMicros ?? 0) / 1_000_000,
        sessions: d?.sessions.size ?? 0,
        getStartedClicks: d?.getStartedClicks ?? 0,
        trafficAvailable: hasCampaignMapping,
        guildInstalls: 0,
      };
    }),
  };
}
