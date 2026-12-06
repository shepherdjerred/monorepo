import type {
  FunnelInput,
  FunnelOutput,
  RetentionInput,
  RetentionOutput,
  TrendMath,
  TrendsInput,
  TrendsOutput,
} from "#shared/contract.ts";
import {
  evaluateOrderedFunnel,
  type FunnelEntityEvent,
} from "#infrastructure/funnel-engine.ts";
import {
  filterWindowEvents,
  matchesAllFilters,
  readFieldValue,
  resolvePersonId,
  type InMemoryStore,
  type StoredEvent,
} from "./in-memory-store.ts";
import {
  addDaysToDateString,
  bucketKeyForDate,
  formatDateInTimezone,
  generateTimeBuckets,
  mondayOfDateString,
  resolveTimeWindow,
} from "#infrastructure/time-helpers.ts";

function trendEntityFor(
  store: InMemoryStore,
  ev: StoredEvent,
  math: TrendMath,
): string | null {
  if (math === "dau") return resolvePersonId(store, ev.distinctId);
  if (math === "unique_sessions") return ev.sessionId;
  return ev.guildId;
}

function aggregateTrendGroup(options: {
  readonly store: InMemoryStore;
  readonly groupEvents: readonly StoredEvent[];
  readonly buckets: readonly string[];
  readonly interval: TrendsInput["interval"];
  readonly timezone: string;
  readonly math: TrendMath;
}): number[] {
  const { store, groupEvents, buckets, interval, timezone, math } = options;
  if (math === "total") {
    const counts = new Map<string, number>();
    for (const ev of groupEvents) {
      const b = bucketKeyForDate(ev.occurredAt, interval, timezone);
      counts.set(b, (counts.get(b) ?? 0) + 1);
    }
    return buckets.map((b) => counts.get(b) ?? 0);
  }
  const sets = new Map<string, Set<string>>();
  for (const ev of groupEvents) {
    const entity = trendEntityFor(store, ev, math);
    if (entity === null) continue;
    const b = bucketKeyForDate(ev.occurredAt, interval, timezone);
    const set = sets.get(b) ?? new Set<string>();
    set.add(entity);
    sets.set(b, set);
  }
  return buckets.map((b) => sets.get(b)?.size ?? 0);
}

export function inMemoryTrends(
  store: InMemoryStore,
  input: TrendsInput,
  now = new Date(),
): TrendsOutput {
  const { start, end } = resolveTimeWindow(input, now);
  const buckets = generateTimeBuckets(
    start,
    end,
    input.interval,
    input.timezone,
  );
  const windowEvents = filterWindowEvents(store, {
    start,
    end,
    siteKey: input.siteKey,
    stage: input.stage,
    source: input.source,
  }).filter((ev) => matchesAllFilters(ev, input.filters));

  const results: TrendsOutput["series"] = [];
  for (const seriesSpec of input.series) {
    const matched = windowEvents.filter(
      (ev) =>
        (seriesSpec.event === null || ev.event === seriesSpec.event) &&
        matchesAllFilters(ev, seriesSpec.filters),
    );
    const groups = new Map<string | null, StoredEvent[]>();
    if (input.breakdown === undefined) {
      groups.set(null, matched);
    } else {
      for (const ev of matched) {
        const key = readFieldValue(ev, input.breakdown) ?? "(none)";
        const list = groups.get(key) ?? [];
        list.push(ev);
        groups.set(key, list);
      }
    }

    const baseLabel = seriesSpec.label ?? seriesSpec.event ?? "All events";
    const seriesRows = [...groups.entries()].map(
      ([breakdownValue, groupEvents]) => {
        const values = aggregateTrendGroup({
          store,
          groupEvents,
          buckets,
          interval: input.interval,
          timezone: input.timezone,
          math: seriesSpec.math,
        });
        return {
          label:
            breakdownValue === null
              ? baseLabel
              : `${baseLabel} · ${breakdownValue}`,
          event: seriesSpec.event,
          breakdownValue,
          values,
          total: values.reduce((a, b) => a + b, 0),
        };
      },
    );
    seriesRows.sort((a, b) => b.total - a.total);
    results.push(...seriesRows.slice(0, 25));
  }

  return { interval: input.interval, buckets, series: results };
}

export function inMemoryFunnel(
  store: InMemoryStore,
  input: FunnelInput,
  now = new Date(),
): FunnelOutput {
  const { start, end } = resolveTimeWindow(input, now);
  const windowEvents = filterWindowEvents(store, {
    start,
    end,
    siteKey: input.siteKey,
    stage: input.stage,
    source: input.source,
  })
    .filter((ev) => matchesAllFilters(ev, input.filters))
    .sort((a, b) => a.occurredAt.getTime() - b.occurredAt.getTime());

  const eventsByEntity = new Map<string, FunnelEntityEvent[]>();
  for (const ev of windowEvents) {
    const entity =
      input.entityKey === "guild"
        ? ev.guildId
        : input.entityKey === "distinct_id"
          ? ev.distinctId
          : resolvePersonId(store, ev.distinctId);
    if (entity === null) continue;
    const stepMatches = input.steps.map(
      (step) => ev.event === step.event && matchesAllFilters(ev, step.filters),
    );
    if (!stepMatches.some(Boolean)) continue;
    const list = eventsByEntity.get(entity) ?? [];
    list.push({ ts: ev.occurredAt.getTime(), stepMatches });
    eventsByEntity.set(entity, list);
  }

  return evaluateOrderedFunnel({
    steps: input.steps,
    windowMinutes: input.windowMinutes,
    eventsByEntity,
  });
}

function resolveCohortBucket(
  ev: StoredEvent,
  tz: string,
  period: "day" | "week",
  firstSeenOnly: boolean,
): string | null {
  const evDay = formatDateInTimezone(ev.occurredAt, tz);
  const toBucket = (day: string) =>
    period === "week" ? mondayOfDateString(day) : day;
  if (!firstSeenOnly) return toBucket(evDay);

  const rawFirstSeen = ev.properties["first_seen_at"];
  if (typeof rawFirstSeen !== "string" || rawFirstSeen.length === 0) {
    return toBucket(evDay);
  }
  const firstSeenDate = new Date(rawFirstSeen);
  if (Number.isNaN(firstSeenDate.getTime())) return toBucket(evDay);
  const firstSeenDay = formatDateInTimezone(firstSeenDate, tz);
  return firstSeenDay === evDay ? toBucket(firstSeenDay) : null;
}

function collectRetentionMaps(
  store: InMemoryStore,
  windowEvents: readonly StoredEvent[],
  input: RetentionInput,
): {
  readonly entityCohort: Map<string, string>;
  readonly entityActive: Map<string, Set<string>>;
} {
  const entityCohort = new Map<string, string>();
  const entityActive = new Map<string, Set<string>>();

  for (const ev of windowEvents) {
    const entity = resolvePersonId(store, ev.distinctId);
    const evDay = formatDateInTimezone(ev.occurredAt, input.timezone);
    const evBucket =
      input.period === "week" ? mondayOfDateString(evDay) : evDay;

    if (input.returnEvent === null || ev.event === input.returnEvent) {
      const set = entityActive.get(entity) ?? new Set<string>();
      set.add(evBucket);
      entityActive.set(entity, set);
    }

    if (ev.event === input.cohortEvent) {
      const cohortBucket = resolveCohortBucket(
        ev,
        input.timezone,
        input.period,
        input.firstSeenOnly,
      );
      const prev = entityCohort.get(entity);
      if (
        cohortBucket !== null &&
        (prev === undefined || cohortBucket < prev)
      ) {
        entityCohort.set(entity, cohortBucket);
      }
    }
  }
  return { entityCohort, entityActive };
}

export function inMemoryRetention(
  store: InMemoryStore,
  input: RetentionInput,
  now = new Date(),
): RetentionOutput {
  const { start, end } = resolveTimeWindow(input, now);
  const stepDays = input.period === "week" ? 7 : 1;
  const nowDay = formatDateInTimezone(now, input.timezone);
  const currentBucket =
    input.period === "week" ? mondayOfDateString(nowDay) : nowDay;
  const cutoff = addDaysToDateString(currentBucket, -stepDays);

  const windowEvents = filterWindowEvents(store, {
    start,
    end,
    siteKey: input.siteKey,
    stage: input.stage,
    source: input.source,
  }).filter((ev) => matchesAllFilters(ev, input.filters));

  const { entityCohort, entityActive } = collectRetentionMaps(
    store,
    windowEvents,
    input,
  );

  const cohortMembers = new Map<string, Set<string>>();
  for (const [entity, cohort] of entityCohort.entries()) {
    if (input.excludeIncompleteFollowingPeriod && cohort >= cutoff) continue;
    const set = cohortMembers.get(cohort) ?? new Set<string>();
    set.add(entity);
    cohortMembers.set(cohort, set);
  }

  const cohorts = [...cohortMembers.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([cohortStart, members]) => {
      const cohortSize = members.size;
      const counts = Array.from({ length: input.periods }, (_, p) => {
        const target = addDaysToDateString(cohortStart, p * stepDays);
        let returned = 0;
        for (const entity of members) {
          if (entityActive.get(entity)?.has(target) === true) returned += 1;
        }
        return returned;
      });
      return {
        cohortStart,
        cohortSize,
        counts,
        rates: counts.map((c) =>
          cohortSize === 0 ? 0 : Math.round((c / cohortSize) * 10_000) / 10_000,
        ),
      };
    });

  return {
    period: input.period,
    timezone: input.timezone,
    periods: input.periods,
    cohorts,
  };
}
