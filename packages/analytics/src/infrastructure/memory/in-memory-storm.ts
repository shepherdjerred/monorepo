import {
  filterWindowEvents,
  type InMemoryStore,
  type StoredEvent,
} from "./in-memory-store.ts";
import type { StormProductStats } from "#infrastructure/repository.ts";
import { DAY_MS, formatDateInTimezone } from "#infrastructure/time-helpers.ts";

function safeNum(value: unknown): number {
  const num = Number(value ?? 0);
  return Number.isFinite(num) ? num : 0;
}

function parseFirstSeenDay(ev: StoredEvent, tz: string): string | null {
  const raw = ev.properties["first_seen_at"];
  if (typeof raw !== "string" || raw.length === 0) return null;
  const parsed = new Date(raw);
  return Number.isNaN(parsed.getTime())
    ? null
    : formatDateInTimezone(parsed, tz);
}

type StormAccum = {
  readonly dailySet: Set<string>;
  readonly weeklySet: Set<string>;
  readonly monthlySet: Set<string>;
  readonly newRetByDay: Map<
    string,
    { newSet: Set<string>; retSet: Set<string> }
  >;
  readonly playtimeByDay: Map<
    string,
    { connectedMs: number; activeMs: number }
  >;
  readonly modeMap: Map<
    string,
    { connectedMs: number; activeMs: number; players: Set<string> }
  >;
  readonly featureMap: Map<
    string,
    {
      feature: string;
      action: string;
      interactions: number;
      players: Set<string>;
    }
  >;
  readonly firstSessions: Map<string, { sessionId: string; occurredAt: Date }>;
  endedSessions: number;
  endedConnMs: number;
  endedActMs: number;
};

function recordStormPlaytime(
  acc: StormAccum,
  ev: StoredEvent,
  day: string,
): void {
  const connMs = safeNum(ev.properties["connected_ms"]);
  const actMs = safeNum(ev.properties["active_ms"]);
  const pd = acc.playtimeByDay.get(day) ?? { connectedMs: 0, activeMs: 0 };
  pd.connectedMs += connMs;
  pd.activeMs += actMs;
  acc.playtimeByDay.set(day, pd);

  const mode =
    typeof ev.properties["mode"] === "string"
      ? ev.properties["mode"]
      : "unknown";
  const m = acc.modeMap.get(mode) ?? {
    connectedMs: 0,
    activeMs: 0,
    players: new Set<string>(),
  };
  m.connectedMs += connMs;
  m.activeMs += actMs;
  m.players.add(ev.distinctId);
  acc.modeMap.set(mode, m);
}

function recordStormFeature(acc: StormAccum, ev: StoredEvent): void {
  const feature =
    typeof ev.properties["feature"] === "string"
      ? ev.properties["feature"]
      : "unknown";
  const action =
    typeof ev.properties["action"] === "string"
      ? ev.properties["action"]
      : "unknown";
  const key = `${feature}\u0000${action}`;
  const f = acc.featureMap.get(key) ?? {
    feature,
    action,
    interactions: 0,
    players: new Set<string>(),
  };
  f.interactions += 1;
  f.players.add(ev.distinctId);
  acc.featureMap.set(key, f);
}

function recordStormEvent(
  acc: StormAccum,
  ev: StoredEvent,
  now: Date,
  tz: string,
): void {
  const ageMs = now.getTime() - ev.occurredAt.getTime();
  if (ageMs <= DAY_MS) acc.dailySet.add(ev.distinctId);
  if (ageMs <= 7 * DAY_MS) acc.weeklySet.add(ev.distinctId);
  if (ageMs <= 30 * DAY_MS) acc.monthlySet.add(ev.distinctId);

  const day = formatDateInTimezone(ev.occurredAt, tz);
  const firstDay = parseFirstSeenDay(ev, tz);
  const dayEntry = acc.newRetByDay.get(day) ?? {
    newSet: new Set<string>(),
    retSet: new Set<string>(),
  };
  if (firstDay === day) dayEntry.newSet.add(ev.distinctId);
  else if (firstDay !== null && firstDay < day)
    dayEntry.retSet.add(ev.distinctId);
  acc.newRetByDay.set(day, dayEntry);

  switch (ev.event) {
    case "storm_playtime_recorded":
      recordStormPlaytime(acc, ev, day);
      break;
    case "storm_session_ended":
      acc.endedSessions += 1;
      acc.endedConnMs += safeNum(ev.properties["connected_ms"]);
      acc.endedActMs += safeNum(ev.properties["active_ms"]);
      break;
    case "storm_session_started":
      if (firstDay === day && ev.sessionId !== null) {
        const prev = acc.firstSessions.get(ev.distinctId);
        if (prev === undefined || ev.occurredAt < prev.occurredAt) {
          acc.firstSessions.set(ev.distinctId, {
            sessionId: ev.sessionId,
            occurredAt: ev.occurredAt,
          });
        }
      }
      break;
    case "storm_feature_interacted":
      recordStormFeature(acc, ev);
      break;
    default:
      break;
  }
}

export function inMemoryStormStats(
  store: InMemoryStore,
  days: number,
  stage: string,
  now = new Date(),
): StormProductStats {
  const tz = "America/Los_Angeles";
  const start = new Date(now.getTime() - days * DAY_MS);
  const stormNames = new Set([
    "storm_session_started",
    "storm_playtime_recorded",
    "storm_feature_interacted",
    "storm_session_ended",
  ]);
  const stormEvents = filterWindowEvents(store, {
    start,
    end: now,
    siteKey: "ts-mc",
    source: "minecraft",
    stage,
  }).filter((e) => stormNames.has(e.event));

  const acc: StormAccum = {
    dailySet: new Set(),
    weeklySet: new Set(),
    monthlySet: new Set(),
    newRetByDay: new Map(),
    playtimeByDay: new Map(),
    modeMap: new Map(),
    featureMap: new Map(),
    firstSessions: new Map(),
    endedSessions: 0,
    endedConnMs: 0,
    endedActMs: 0,
  };

  for (const ev of stormEvents) recordStormEvent(acc, ev, now, tz);

  let completedFirst = 0;
  let firstActMs = 0;
  let reached10 = 0;
  for (const ev of stormEvents) {
    if (
      ev.event === "storm_session_ended" &&
      ev.sessionId !== null &&
      acc.firstSessions.get(ev.distinctId)?.sessionId === ev.sessionId
    ) {
      const actMs = safeNum(ev.properties["active_ms"]);
      completedFirst += 1;
      firstActMs += actMs;
      if (actMs >= 600_000) reached10 += 1;
    }
  }

  return {
    activePlayers: {
      dailyPlayers: acc.dailySet.size,
      weeklyPlayers: acc.weeklySet.size,
      monthlyPlayers: acc.monthlySet.size,
    },
    dailyNewReturning: [...acc.newRetByDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, e]) => ({
        day,
        newPlayers: e.newSet.size,
        returningPlayers: e.retSet.size,
      })),
    dailyPlaytime: [...acc.playtimeByDay.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([day, e]) => ({
        day,
        connectedHours: e.connectedMs / 3_600_000,
        activeHours: e.activeMs / 3_600_000,
      })),
    playtimeByMode: [...acc.modeMap.entries()]
      .map(([mode, e]) => ({
        mode,
        connectedHours: e.connectedMs / 3_600_000,
        activeHours: e.activeMs / 3_600_000,
        uniquePlayers: e.players.size,
      }))
      .sort((a, b) => b.connectedHours - a.connectedHours),
    completedSessions: {
      sessions: acc.endedSessions,
      meanConnectedMinutes:
        acc.endedSessions === 0
          ? 0
          : acc.endedConnMs / acc.endedSessions / 60_000,
      meanActiveMinutes:
        acc.endedSessions === 0
          ? 0
          : acc.endedActMs / acc.endedSessions / 60_000,
    },
    firstSessions: {
      completedFirstSessions: completedFirst,
      meanActiveMinutes:
        completedFirst === 0 ? 0 : firstActMs / completedFirst / 60_000,
      reachedTenActiveMinutes: reached10,
    },
    features: [...acc.featureMap.values()]
      .map((f) => ({
        feature: f.feature,
        action: f.action,
        interactions: f.interactions,
        uniquePlayers: f.players.size,
      }))
      .sort(
        (a, b) =>
          b.uniquePlayers - a.uniquePlayers || b.interactions - a.interactions,
      ),
  };
}
