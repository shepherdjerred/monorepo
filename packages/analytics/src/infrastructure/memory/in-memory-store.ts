import { timingSafeEqual } from "node:crypto";
import type { NormalizedEvent, PersonAction } from "#domain/normalize.ts";
import type { PropertyFilter } from "#shared/contract.ts";
import type {
  PinterestDailyMetricInput,
  PinterestEntityInput,
} from "#shared/ingest-contract.ts";

export type StoredSite = {
  readonly siteKey: string;
  readonly hostname: string;
  readonly aliases: readonly string[];
  readonly writeToken: string;
  readonly enabled: boolean;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type StoredPerson = {
  readonly id: string;
  properties: Record<string, unknown>;
  firstSeenAt: Date;
  lastSeenAt: Date;
};

export type StoredEvent = NormalizedEvent & {
  readonly receivedAt: Date;
};

export type InMemoryStore = {
  readonly sites: Map<string, StoredSite>;
  readonly persons: Map<string, StoredPerson>;
  readonly distinctToPerson: Map<string, string>;
  readonly events: StoredEvent[];
  readonly dedupeKeys: Set<string>;
  readonly pinterestEntities: Map<string, PinterestEntityInput>;
  readonly pinterestMetrics: Map<string, PinterestDailyMetricInput>;
};

export function createInMemoryStore(): InMemoryStore {
  return {
    sites: new Map(),
    persons: new Map(),
    distinctToPerson: new Map(),
    events: [],
    dedupeKeys: new Set(),
    pinterestEntities: new Map(),
    pinterestMetrics: new Map(),
  };
}

export function safeTokenEquals(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  return bufA.byteLength === bufB.byteLength && timingSafeEqual(bufA, bufB);
}

export function resolvePersonId(
  store: InMemoryStore,
  distinctId: string,
): string {
  return store.distinctToPerson.get(distinctId) ?? distinctId;
}

function ensurePerson(
  store: InMemoryStore,
  distinctId: string,
  occurredAt: Date,
): StoredPerson {
  const existingId = store.distinctToPerson.get(distinctId);
  const existing =
    existingId === undefined ? undefined : store.persons.get(existingId);
  if (existing !== undefined) {
    if (occurredAt < existing.firstSeenAt) existing.firstSeenAt = occurredAt;
    if (occurredAt > existing.lastSeenAt) existing.lastSeenAt = occurredAt;
    return existing;
  }
  const id = crypto.randomUUID();
  const created: StoredPerson = {
    id,
    properties: {},
    firstSeenAt: occurredAt,
    lastSeenAt: occurredAt,
  };
  store.persons.set(id, created);
  store.distinctToPerson.set(distinctId, id);
  return created;
}

function mergeAnonymousPerson(
  store: InMemoryStore,
  primary: StoredPerson,
  anonDistinctId: string,
): void {
  const anonPersonId = store.distinctToPerson.get(anonDistinctId);
  if (anonPersonId === undefined || anonPersonId === primary.id) {
    store.distinctToPerson.set(anonDistinctId, primary.id);
    return;
  }
  const anonPerson = store.persons.get(anonPersonId);
  if (anonPerson !== undefined) {
    primary.properties = { ...anonPerson.properties, ...primary.properties };
    if (anonPerson.firstSeenAt < primary.firstSeenAt) {
      primary.firstSeenAt = anonPerson.firstSeenAt;
    }
    if (anonPerson.lastSeenAt > primary.lastSeenAt) {
      primary.lastSeenAt = anonPerson.lastSeenAt;
    }
  }
  for (const [did, pid] of store.distinctToPerson.entries()) {
    if (pid === anonPersonId) store.distinctToPerson.set(did, primary.id);
  }
  store.persons.delete(anonPersonId);
}

export function applyPersonAction(
  store: InMemoryStore,
  action: PersonAction,
): void {
  const primary = ensurePerson(store, action.distinctId, action.occurredAt);
  if (
    action.kind === "identify" &&
    action.anonymousDistinctId !== null &&
    action.anonymousDistinctId !== action.distinctId
  ) {
    mergeAnonymousPerson(store, primary, action.anonymousDistinctId);
  }
  for (const [k, v] of Object.entries(action.setOnceProperties)) {
    if (!(k in primary.properties)) primary.properties[k] = v;
  }
  for (const [k, v] of Object.entries(action.setProperties)) {
    primary.properties[k] = v;
  }
}

const COLUMN_GETTERS: Readonly<
  Record<string, (ev: StoredEvent) => string | null>
> = {
  site_key: (e) => e.siteKey,
  siteKey: (e) => e.siteKey,
  host: (e) => e.host,
  $host: (e) => e.host,
  pathname: (e) => e.pathname,
  $pathname: (e) => e.pathname,
  referrer_domain: (e) => e.referrerDomain,
  $referrer_domain: (e) => e.referrerDomain,
  $referring_domain: (e) => e.referrerDomain,
  utm_source: (e) => e.utmSource,
  $initial_utm_source: (e) => e.utmSource,
  utm_medium: (e) => e.utmMedium,
  utm_campaign: (e) => e.utmCampaign,
  utm_content: (e) => e.utmContent,
  guild_id: (e) => e.guildId,
  country_code: (e) => e.countryCode,
  city: (e) => e.city,
  browser: (e) => e.browser,
  os: (e) => e.os,
  device_type: (e) => e.deviceType,
  source: (e) => e.source,
  stage: (e) => e.stage,
};

export function readFieldValue(event: StoredEvent, key: string): string | null {
  const getter = COLUMN_GETTERS[key];
  if (getter !== undefined) return getter(event);
  const val = event.properties[key];
  if (typeof val === "string") return val;
  if (typeof val === "number" || typeof val === "boolean") return String(val);
  return null;
}

export function matchesAllFilters(
  event: StoredEvent,
  filters: readonly PropertyFilter[],
): boolean {
  return filters.every((filter) => {
    const actual = readFieldValue(event, filter.key);
    if (filter.operator === "exact") return actual === filter.value;
    if (filter.operator === "exact_ci") {
      return actual?.trim().toLowerCase() === filter.value.trim().toLowerCase();
    }
    if (filter.operator === "neq") return actual !== filter.value;
    if (filter.operator === "neq_ci") {
      return (
        (actual?.trim().toLowerCase() ?? "") !==
        filter.value.trim().toLowerCase()
      );
    }
    return actual?.toLowerCase().includes(filter.value.toLowerCase()) === true;
  });
}

export function filterWindowEvents(
  store: InMemoryStore,
  filter: {
    readonly start: Date;
    readonly end: Date;
    readonly siteKey?: string | undefined;
    readonly stage?: string | undefined;
    readonly source?: string | undefined;
  },
): StoredEvent[] {
  return store.events.filter((e) => {
    if (e.occurredAt < filter.start || e.occurredAt > filter.end) return false;
    if (filter.siteKey !== undefined && e.siteKey !== filter.siteKey) {
      return false;
    }
    if (
      filter.stage !== undefined &&
      filter.stage !== "all" &&
      e.stage !== filter.stage
    ) {
      return false;
    }
    return filter.source === undefined || e.source === filter.source;
  });
}
