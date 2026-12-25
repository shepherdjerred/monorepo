import { validateReadOnlySql } from "#domain/sql-guard.ts";
import type {
  FrictionInput,
  FrictionOutput,
  LiveEventsInput,
  LiveEventsOutput,
  SchemaInput,
  SchemaOutput,
  SessionTimelineInput,
  SessionTimelineOutput,
  SqlQueryInput,
  SqlQueryOutput,
} from "#shared/contract.ts";
import {
  filterWindowEvents,
  resolvePersonId,
  type InMemoryStore,
} from "./in-memory-store.ts";
import { DAY_MS } from "#infrastructure/time-helpers.ts";

/** Mirrors `FRICTION_SELECTOR_SQL`. */
function frictionSelector(properties: Record<string, unknown>): string {
  const { selector, tag, role, track_id: trackId } = properties;
  if (typeof selector === "string") return selector;
  const target = [
    typeof tag === "string" ? tag : "",
    typeof role === "string" ? `[role="${role}"]` : "",
    typeof trackId === "string" ? `[data-track="${trackId}"]` : "",
  ].join("");
  return target === "" ? "(unknown)" : target;
}

export function inMemoryFriction(
  store: InMemoryStore,
  input: FrictionInput,
  now = new Date(),
): FrictionOutput {
  const start = new Date(now.getTime() - input.days * DAY_MS);
  const frictionEvents = filterWindowEvents(store, {
    start,
    end: now,
    siteKey: input.siteKey,
    stage: input.stage,
  }).filter((e) => e.event === "$rageclick" || e.event === "$dead_click");

  const hotspots = new Map<
    string,
    {
      siteKey: string;
      host: string;
      pathname: string;
      selector: string;
      rageclicks: number;
      deadClicks: number;
      sessions: Set<string>;
      lastSeenAt: Date;
      sampleSessionId: string | null;
    }
  >();
  const allSessions = new Set<string>();
  let totalRageclicks = 0;
  let totalDeadClicks = 0;

  for (const ev of frictionEvents) {
    const host = ev.host ?? ev.siteKey;
    const pathname = ev.pathname ?? "(unknown)";
    const selector = frictionSelector(ev.properties);
    const key = `${ev.siteKey}\u0000${host}\u0000${pathname}\u0000${selector}`;
    const h = hotspots.get(key) ?? {
      siteKey: ev.siteKey,
      host,
      pathname,
      selector,
      rageclicks: 0,
      deadClicks: 0,
      sessions: new Set<string>(),
      lastSeenAt: ev.occurredAt,
      sampleSessionId: ev.sessionId,
    };
    if (ev.event === "$rageclick") {
      h.rageclicks += 1;
      totalRageclicks += 1;
    } else {
      h.deadClicks += 1;
      totalDeadClicks += 1;
    }
    if (ev.sessionId !== null) {
      h.sessions.add(ev.sessionId);
      allSessions.add(ev.sessionId);
      h.sampleSessionId ??= ev.sessionId;
    }
    if (ev.occurredAt > h.lastSeenAt) {
      h.lastSeenAt = ev.occurredAt;
      if (ev.sessionId !== null) h.sampleSessionId = ev.sessionId;
    }
    hotspots.set(key, h);
  }

  return {
    windowDays: input.days,
    totals: {
      rageclicks: totalRageclicks,
      deadClicks: totalDeadClicks,
      affectedSessions: allSessions.size,
    },
    hotspots: [...hotspots.values()]
      .map((h) => ({
        siteKey: h.siteKey,
        host: h.host,
        pathname: h.pathname,
        selector: h.selector,
        rageclicks: h.rageclicks,
        deadClicks: h.deadClicks,
        totalFriction: h.rageclicks + h.deadClicks,
        affectedSessions: h.sessions.size,
        lastSeenAt: h.lastSeenAt.toISOString(),
        sampleSessionId: h.sampleSessionId,
      }))
      .sort((a, b) => b.totalFriction - a.totalFriction)
      .slice(0, input.limit),
  };
}

export function inMemorySessionTimeline(
  store: InMemoryStore,
  input: SessionTimelineInput,
): SessionTimelineOutput | null {
  const matched = store.events
    .filter((e) => e.sessionId === input.sessionId)
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());
  const first = matched[0];
  const last = matched.at(-1);
  if (first === undefined || last === undefined) return null;

  return {
    sessionId: input.sessionId,
    siteKey: first.siteKey,
    host: first.host,
    distinctId: first.distinctId,
    personId: resolvePersonId(store, first.distinctId),
    startedAt: first.occurredAt.toISOString(),
    endedAt: last.occurredAt.toISOString(),
    durationMs: Math.max(
      0,
      last.occurredAt.getTime() - first.occurredAt.getTime(),
    ),
    countryCode: first.countryCode,
    city: first.city,
    browser: first.browser,
    os: first.os,
    deviceType: first.deviceType,
    utmSource: first.utmSource,
    utmCampaign: first.utmCampaign,
    referrerDomain: first.referrerDomain,
    events: matched.map((ev) => ({
      id: ev.id,
      occurredAt: ev.occurredAt.toISOString(),
      event: ev.event,
      pathname: ev.pathname,
      dwellMs: ev.dwellMs,
      maxScrollPct: ev.maxScrollPct,
      lcpMs: ev.lcpMs,
      inpMs: ev.inpMs,
      cls: ev.cls,
      fcpMs: ev.fcpMs,
      properties: ev.properties,
    })),
  };
}

export function inMemoryLiveEvents(
  store: InMemoryStore,
  input: LiveEventsInput,
): LiveEventsOutput {
  const beforeMs =
    input.before === undefined ? null : new Date(input.before).getTime();
  const filtered = store.events
    .filter((e) => {
      if (input.siteKey !== undefined && e.siteKey !== input.siteKey) {
        return false;
      }
      if (input.event !== undefined && e.event !== input.event) return false;
      if (input.guildId !== undefined && e.guildId !== input.guildId) {
        return false;
      }
      if (input.distinctId !== undefined && e.distinctId !== input.distinctId) {
        return false;
      }
      if (input.sessionId !== undefined && e.sessionId !== input.sessionId) {
        return false;
      }
      if (input.stage !== "all" && e.stage !== input.stage) return false;
      return beforeMs === null || e.occurredAt.getTime() < beforeMs;
    })
    .sort((a, b) => b.occurredAt.getTime() - a.occurredAt.getTime());

  const page = filtered.slice(0, input.limit);
  const lastItem = page.at(-1);
  return {
    items: page.map((e) => ({
      id: e.id,
      occurredAt: e.occurredAt.toISOString(),
      receivedAt: e.receivedAt.toISOString(),
      siteKey: e.siteKey,
      stage: e.stage,
      source: e.source,
      event: e.event,
      distinctId: e.distinctId,
      personId: resolvePersonId(store, e.distinctId),
      guildId: e.guildId,
      sessionId: e.sessionId,
      host: e.host,
      pathname: e.pathname,
      referrerDomain: e.referrerDomain,
      utmSource: e.utmSource,
      utmCampaign: e.utmCampaign,
      countryCode: e.countryCode,
      browser: e.browser,
      os: e.os,
      deviceType: e.deviceType,
      properties: e.properties,
    })),
    nextBefore:
      lastItem !== undefined && filtered.length > input.limit
        ? lastItem.occurredAt.toISOString()
        : null,
  };
}

export function inMemorySchema(
  store: InMemoryStore,
  input: SchemaInput,
  now = new Date(),
): SchemaOutput {
  const start = new Date(now.getTime() - input.days * DAY_MS);
  const windowEvents = filterWindowEvents(store, {
    start,
    end: now,
    siteKey: input.siteKey,
    stage: input.stage,
  });

  const byEvent = new Map<
    string,
    {
      count: number;
      lastSeenAt: Date;
      sources: Set<string>;
      siteKeys: Set<string>;
      propertyKeys: Set<string>;
    }
  >();

  for (const ev of windowEvents) {
    const entry = byEvent.get(ev.event) ?? {
      count: 0,
      lastSeenAt: ev.occurredAt,
      sources: new Set<string>(),
      siteKeys: new Set<string>(),
      propertyKeys: new Set<string>(),
    };
    entry.count += 1;
    if (ev.occurredAt > entry.lastSeenAt) entry.lastSeenAt = ev.occurredAt;
    entry.sources.add(ev.source);
    entry.siteKeys.add(ev.siteKey);
    for (const key of Object.keys(ev.properties)) entry.propertyKeys.add(key);
    byEvent.set(ev.event, entry);
  }

  return {
    windowDays: input.days,
    events: [...byEvent.entries()]
      .map(([event, entry]) => ({
        event,
        count: entry.count,
        lastSeenAt: entry.lastSeenAt.toISOString(),
        sources: [...entry.sources].sort(),
        siteKeys: [...entry.siteKeys].sort(),
        propertyKeys: [...entry.propertyKeys].sort(),
      }))
      .sort((a, b) => b.count - a.count || a.event.localeCompare(b.event)),
  };
}

export function inMemorySql(
  store: InMemoryStore,
  input: SqlQueryInput,
): SqlQueryOutput {
  const started = performance.now();
  const validation = validateReadOnlySql(input.query);
  if (!validation.ok) throw new Error(validation.error);

  const lower = validation.sanitizedSql.toLowerCase();
  if (
    /\bfrom\s+sites\b/u.test(lower) ||
    /\bfrom\s+person_distinct_ids\b/u.test(lower)
  ) {
    throw new Error("permission denied for relation (read-only sandbox)");
  }

  let rows: Record<string, unknown>[];
  if (/\bpublic_sites\b/u.test(lower)) {
    rows = [...store.sites.values()].map((s) => ({
      site_key: s.siteKey,
      hostname: s.hostname,
      enabled: s.enabled,
    }));
  } else if (/\bpinterest_entities\b/u.test(lower)) {
    rows = [...store.pinterestEntities.values()].map((e) => ({
      entity_type: e.entityType,
      entity_id: e.entityId,
      name: e.name,
      status: e.status,
      utm_campaign: e.utmCampaign ?? null,
    }));
  } else {
    rows = store.events.map((e) => ({
      occurred_at: e.occurredAt.toISOString(),
      site_key: e.siteKey,
      event: e.event,
      distinct_id: e.distinctId,
      person_id: resolvePersonId(store, e.distinctId),
      pathname: e.pathname,
    }));
  }

  const truncated = rows.length > input.limit;
  const sliced = rows.slice(0, input.limit);
  const firstRow = sliced[0];
  return {
    columns: firstRow === undefined ? [] : Object.keys(firstRow),
    rows: sliced,
    rowCount: sliced.length,
    truncated,
    durationMs: Math.round((performance.now() - started) * 100) / 100,
  };
}
