import type {
  NativeCaptureEvent,
  PostHogWireEvent,
} from "#shared/ingest-contract.ts";
import { extractGeoIp, type GeoIpHeaders } from "./geoip.ts";
import {
  checkHostAllowed,
  extractReferrerDomain,
  firstInt,
  firstNumber,
  firstString,
  inferSiteKey,
  inferSource,
  inferStage,
  normalizeHostname,
  parseTimestamp,
  readBoolean,
  readRecord,
  readString,
  sanitizePathname,
  sanitizeProperties,
} from "./normalize-helpers.ts";
import { parseUserAgent } from "./user-agent.ts";

const FRICTION_EVENTS = new Set(["$rageclick", "$dead_click"]);

export type NormalizedEvent = {
  readonly id: string;
  readonly occurredAt: Date;
  readonly insertId: string | null;
  readonly siteKey: string;
  readonly stage: string;
  readonly source: string;
  readonly event: string;
  readonly distinctId: string;
  readonly sessionId: string | null;
  readonly host: string | null;
  readonly pathname: string | null;
  readonly referrerDomain: string | null;
  readonly utmSource: string | null;
  readonly utmMedium: string | null;
  readonly utmCampaign: string | null;
  readonly utmContent: string | null;
  readonly guildId: string | null;
  readonly countryCode: string | null;
  readonly city: string | null;
  readonly browser: string | null;
  readonly os: string | null;
  readonly deviceType: string | null;
  readonly lcpMs: number | null;
  readonly inpMs: number | null;
  readonly cls: number | null;
  readonly fcpMs: number | null;
  readonly dwellMs: number | null;
  readonly maxScrollPct: number | null;
  readonly properties: Record<string, unknown>;
};

export type IdentifyAction = {
  readonly kind: "identify";
  readonly distinctId: string;
  readonly anonymousDistinctId: string | null;
  readonly setProperties: Record<string, unknown>;
  readonly setOnceProperties: Record<string, unknown>;
  readonly occurredAt: Date;
};

export type SetPersonPropertiesAction = {
  readonly kind: "set";
  readonly distinctId: string;
  readonly setProperties: Record<string, unknown>;
  readonly setOnceProperties: Record<string, unknown>;
  readonly occurredAt: Date;
};

export type PersonAction = IdentifyAction | SetPersonPropertiesAction;

export type NormalizationResult =
  | {
      readonly status: "accepted";
      readonly event: NormalizedEvent;
      readonly personAction: PersonAction | null;
    }
  | {
      readonly status: "dropped";
      readonly reason:
        | "missing_distinct_id"
        | "disallowed_host"
        | "dev_host_in_prod"
        | "invalid_event";
    };

export type NormalizeContext = {
  readonly defaultSiteKey?: string | undefined;
  readonly defaultSource?: string | undefined;
  readonly allowedHosts?: ReadonlySet<string> | undefined;
  readonly hostToSiteKey?: ReadonlyMap<string, string> | undefined;
  readonly userAgent?: string | null | undefined;
  readonly geoHeaders?: GeoIpHeaders | undefined;
  readonly now?: Date | undefined;
};

function buildPersonAction(input: {
  readonly eventName: string;
  readonly distinctId: string;
  readonly anonymousDistinctId: string | null;
  readonly rawProperties: Record<string, unknown>;
  readonly setProperties: Record<string, unknown>;
  readonly setOnceProperties: Record<string, unknown>;
  readonly occurredAt: Date;
}): PersonAction | null {
  const setProps = sanitizeProperties(input.setProperties);
  const setOnceProps = sanitizeProperties(input.setOnceProperties);

  if (input.eventName === "$identify" || input.eventName === "$create_alias") {
    return {
      kind: "identify",
      distinctId: input.distinctId,
      anonymousDistinctId: firstString([
        input.anonymousDistinctId,
        input.rawProperties["$anon_distinct_id"],
        input.rawProperties["alias"],
      ]),
      setProperties: setProps,
      setOnceProperties: setOnceProps,
      occurredAt: input.occurredAt,
    };
  }
  const hasUpdates =
    input.eventName === "$set" ||
    Object.keys(setProps).length > 0 ||
    Object.keys(setOnceProps).length > 0;
  return hasUpdates
    ? {
        kind: "set",
        distinctId: input.distinctId,
        setProperties: setProps,
        setOnceProperties: setOnceProps,
        occurredAt: input.occurredAt,
      }
    : null;
}

type RawNormalizedInput = {
  readonly event: string;
  readonly distinctId: string | null;
  readonly anonymousDistinctId: string | null;
  readonly sessionId: string | null;
  readonly insertId: string | null;
  readonly occurredAt: Date;
  readonly explicitSiteKey: string | null;
  readonly explicitStage: string | null;
  readonly explicitSource: string | null;
  readonly rawHost: string | null;
  readonly rawPathname: string | null;
  readonly rawReferrer: string | null;
  readonly rawReferrerDomain: string | null;
  readonly utmSource: string | null;
  readonly utmMedium: string | null;
  readonly utmCampaign: string | null;
  readonly utmContent: string | null;
  readonly guildId: string | null;
  readonly lcpMs: number | null;
  readonly inpMs: number | null;
  readonly cls: number | null;
  readonly fcpMs: number | null;
  readonly dwellMs: number | null;
  readonly maxScrollPct: number | null;
  readonly disableGeoip: boolean;
  readonly rawProperties: Record<string, unknown>;
  readonly setProperties: Record<string, unknown>;
  readonly setOnceProperties: Record<string, unknown>;
};

function finalizeNormalized(
  input: RawNormalizedInput,
  ctx: NormalizeContext,
): NormalizationResult {
  const eventName = input.event.trim().slice(0, 128);
  if (eventName.length === 0) {
    return { status: "dropped", reason: "invalid_event" };
  }
  if (input.distinctId === null) {
    return { status: "dropped", reason: "missing_distinct_id" };
  }

  const host = normalizeHostname(input.rawHost);
  const stage = inferStage(input.explicitStage, host);
  const source = inferSource(
    input.explicitSource,
    eventName,
    input.rawProperties,
    ctx.defaultSource ?? "web",
  );

  const hostRejection = checkHostAllowed({
    source,
    stage,
    host,
    allowedHosts: ctx.allowedHosts,
  });
  if (hostRejection !== null) {
    return { status: "dropped", reason: hostRejection };
  }

  const siteKey = inferSiteKey({
    explicitSiteKey: input.explicitSiteKey,
    host,
    hostToSiteKey: ctx.hostToSiteKey,
    defaultSiteKey: ctx.defaultSiteKey,
    event: eventName,
    props: input.rawProperties,
  });

  const geo = extractGeoIp({
    source,
    disableGeoip: input.disableGeoip,
    headers: ctx.geoHeaders ?? {},
  });

  const ua =
    source === "web"
      ? parseUserAgent(
          ctx.userAgent ?? readString(input.rawProperties["$raw_user_agent"]),
        )
      : { browser: null, os: null, deviceType: null };

  const sanitizedProps = sanitizeProperties(input.rawProperties, {
    isFrictionEvent: FRICTION_EVENTS.has(eventName),
  });

  const personAction = buildPersonAction({
    eventName,
    distinctId: input.distinctId,
    anonymousDistinctId: input.anonymousDistinctId,
    rawProperties: input.rawProperties,
    setProperties: input.setProperties,
    setOnceProperties: input.setOnceProperties,
    occurredAt: input.occurredAt,
  });

  const normalized: NormalizedEvent = {
    id: crypto.randomUUID(),
    occurredAt: input.occurredAt,
    insertId: input.insertId,
    siteKey,
    stage,
    source,
    event: eventName,
    distinctId: input.distinctId,
    sessionId: input.sessionId,
    host,
    pathname: sanitizePathname(input.rawPathname),
    referrerDomain: extractReferrerDomain(
      input.rawReferrer,
      input.rawReferrerDomain,
    ),
    utmSource: input.utmSource,
    utmMedium: input.utmMedium,
    utmCampaign: input.utmCampaign,
    utmContent: input.utmContent,
    guildId: input.guildId,
    countryCode:
      geo.countryCode ?? readString(input.rawProperties["$geoip_country_code"]),
    city: geo.city ?? readString(input.rawProperties["$geoip_city_name"]),
    browser: ua.browser ?? readString(input.rawProperties["$browser"]),
    os: ua.os ?? readString(input.rawProperties["$os"]),
    deviceType:
      ua.deviceType ?? readString(input.rawProperties["$device_type"]),
    lcpMs: input.lcpMs,
    inpMs: input.inpMs,
    cls: input.cls,
    fcpMs: input.fcpMs,
    dwellMs: input.dwellMs,
    maxScrollPct:
      input.maxScrollPct === null
        ? null
        : Math.max(0, Math.min(100, input.maxScrollPct)),
    properties: sanitizedProps,
  };

  return { status: "accepted", event: normalized, personAction };
}

function mergeSetProps(
  props: Record<string, unknown>,
  rawSet: Record<string, unknown> | undefined,
  rawSetOnce: Record<string, unknown> | undefined,
): {
  readonly setProperties: Record<string, unknown>;
  readonly setOnceProperties: Record<string, unknown>;
} {
  return {
    setProperties: { ...readRecord(props["$set"]), ...readRecord(rawSet) },
    setOnceProperties: {
      ...readRecord(props["$set_once"]),
      ...readRecord(rawSetOnce),
    },
  };
}

/** Resolves the effective event source for a native `/v1/capture` event. */
export function resolveNativeEventSource(
  raw: NativeCaptureEvent,
  defaultSource = "web",
): string {
  const props = readRecord(raw.properties);
  const explicitSource = firstString([raw.source, props["source"]]);
  const disableGeoip =
    raw.disableGeoip === true ||
    raw.disable_geoip === true ||
    readBoolean(props["$geoip_disable"]);
  const rawHost = firstString([
    raw.host,
    props["$host"],
    props["host"],
    props["$current_url"],
  ]);
  const fallbackSource =
    disableGeoip && rawHost === null ? "backend" : defaultSource;
  return inferSource(explicitSource, raw.event.trim(), props, fallbackSource);
}

/** Normalizes a native `/v1/capture` event. */
export function normalizeNativeEvent(
  raw: NativeCaptureEvent,
  ctx: NormalizeContext = {},
): NormalizationResult {
  const now = ctx.now ?? new Date();
  const props = readRecord(raw.properties);
  const { setProperties, setOnceProperties } = mergeSetProps(
    props,
    raw.$set,
    raw.$set_once,
  );
  const disableGeoip =
    raw.disableGeoip === true ||
    raw.disable_geoip === true ||
    readBoolean(props["$geoip_disable"]);
  const rawHost = firstString([
    raw.host,
    props["$host"],
    props["host"],
    props["$current_url"],
  ]);
  const effectiveDefaultSource =
    disableGeoip && rawHost === null ? "backend" : (ctx.defaultSource ?? "web");

  return finalizeNormalized(
    {
      event: raw.event,
      distinctId: firstString([
        raw.distinctId,
        raw.distinct_id,
        props["distinct_id"],
      ]),
      anonymousDistinctId: firstString([
        raw.anonDistinctId,
        raw.anon_distinct_id,
        props["$anon_distinct_id"],
        props["alias"],
      ]),
      sessionId: firstString([
        raw.sessionId,
        raw.session_id,
        props["$session_id"],
        props["session_id"],
      ]),
      insertId: firstString([
        raw.insertId,
        raw.insert_id,
        raw.event_id,
        props["$insert_id"],
        props["event_id"],
      ]),
      occurredAt: parseTimestamp(raw.timestamp, now),
      explicitSiteKey: firstString([
        raw.siteKey,
        raw.site_key,
        props["site_key"],
      ]),
      explicitStage: firstString([raw.stage, props["stage"]]),
      explicitSource: firstString([raw.source, props["source"]]),
      rawHost,
      rawPathname: firstString([
        raw.pathname,
        props["$pathname"],
        props["pathname"],
        props["$current_url"],
      ]),
      rawReferrer: firstString([raw.referrer, props["$referrer"]]),
      rawReferrerDomain: firstString([
        raw.referrerDomain,
        props["$referrer_domain"],
        props["$referring_domain"],
      ]),
      utmSource: firstString([raw.utmSource, props["utm_source"]]),
      utmMedium: firstString([raw.utmMedium, props["utm_medium"]]),
      utmCampaign: firstString([raw.utmCampaign, props["utm_campaign"]]),
      utmContent: firstString([raw.utmContent, props["utm_content"]]),
      guildId: firstString([raw.guildId, props["guild_id"]]),
      lcpMs: firstNumber([
        raw.lcpMs,
        props["$web_vitals_LCP_value"],
        props["lcp_ms"],
      ]),
      inpMs: firstNumber([
        raw.inpMs,
        props["$web_vitals_INP_value"],
        props["inp_ms"],
      ]),
      cls: firstNumber([raw.cls, props["$web_vitals_CLS_value"], props["cls"]]),
      fcpMs: firstNumber([
        raw.fcpMs,
        props["$web_vitals_FCP_value"],
        props["fcp_ms"],
      ]),
      dwellMs: firstInt([
        raw.dwellMs,
        props["dwell_ms"],
        props["$prev_pageview_duration"],
      ]),
      maxScrollPct: firstInt([
        raw.maxScrollPct,
        props["max_scroll_pct"],
        props["$prev_pageview_max_scroll_percentage"],
      ]),
      disableGeoip,
      rawProperties: props,
      setProperties,
      setOnceProperties,
    },
    { ...ctx, defaultSource: effectiveDefaultSource },
  );
}

/** Normalizes historical PostHog exports for read-only catch-up comparison. */
export function normalizePostHogEvent(
  raw: PostHogWireEvent,
  ctx: NormalizeContext = {},
): NormalizationResult {
  const now = ctx.now ?? new Date();
  const props = readRecord(raw.properties);
  const { setProperties, setOnceProperties } = mergeSetProps(
    props,
    raw.$set,
    raw.$set_once,
  );
  const explicitSource =
    readString(props["source"]) ??
    (readString(props["$lib"]) === "posthog-node" ? "backend" : null);

  return finalizeNormalized(
    {
      event: raw.event,
      distinctId: firstString([raw.distinct_id, props["distinct_id"]]),
      anonymousDistinctId: firstString([
        props["$anon_distinct_id"],
        props["alias"],
      ]),
      sessionId: firstString([props["$session_id"], props["session_id"]]),
      insertId: firstString([props["$insert_id"], props["event_id"], raw.uuid]),
      occurredAt: parseTimestamp(raw.timestamp, now),
      explicitSiteKey: readString(props["site_key"]),
      explicitStage: readString(props["stage"]),
      explicitSource,
      rawHost: firstString([
        props["$host"],
        props["host"],
        props["$current_url"],
      ]),
      rawPathname: firstString([
        props["$pathname"],
        props["pathname"],
        props["$current_url"],
      ]),
      rawReferrer: readString(props["$referrer"]),
      rawReferrerDomain: firstString([
        props["$referrer_domain"],
        props["$referring_domain"],
      ]),
      utmSource: readString(props["utm_source"]),
      utmMedium: readString(props["utm_medium"]),
      utmCampaign: readString(props["utm_campaign"]),
      utmContent: readString(props["utm_content"]),
      guildId: readString(props["guild_id"]),
      lcpMs: firstNumber([props["$web_vitals_LCP_value"], props["lcp_ms"]]),
      inpMs: firstNumber([props["$web_vitals_INP_value"], props["inp_ms"]]),
      cls: firstNumber([props["$web_vitals_CLS_value"], props["cls"]]),
      fcpMs: firstNumber([props["$web_vitals_FCP_value"], props["fcp_ms"]]),
      dwellMs: firstInt([props["dwell_ms"], props["$prev_pageview_duration"]]),
      maxScrollPct: firstInt([
        props["max_scroll_pct"],
        props["$prev_pageview_max_scroll_percentage"],
      ]),
      disableGeoip: readBoolean(props["$geoip_disable"]),
      rawProperties: props,
      setProperties,
      setOnceProperties,
    },
    { ...ctx, defaultSource: ctx.defaultSource ?? "backend" },
  );
}
