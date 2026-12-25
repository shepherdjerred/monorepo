import type { PropertyFilter } from "#shared/contract.ts";

const FIRST_CLASS_COLUMNS: Readonly<Record<string, string>> = {
  distinct_id: "distinct_id",
  site_key: "site_key",
  siteKey: "site_key",
  host: "host",
  $host: "host",
  pathname: "pathname",
  $pathname: "pathname",
  referrer_domain: "referrer_domain",
  $referrer_domain: "referrer_domain",
  $referring_domain: "referrer_domain",
  utm_source: "utm_source",
  $initial_utm_source: "utm_source",
  utm_medium: "utm_medium",
  utm_campaign: "utm_campaign",
  utm_content: "utm_content",
  guild_id: "guild_id",
  country_code: "country_code",
  city: "city",
  browser: "browser",
  os: "os",
  device_type: "device_type",
  source: "source",
  stage: "stage",
};

const VALID_TZ_PATTERN = /^[\w/+.-]{1,64}$/u;

export function sanitizeTimezone(tz: string): string {
  if (!VALID_TZ_PATTERN.test(tz)) {
    throw new Error(`Invalid timezone: ${tz}`);
  }
  return tz;
}

export class SqlParamBuilder {
  readonly values: unknown[] = [];

  add(value: unknown): string {
    this.values.push(value);
    return `$${String(this.values.length)}`;
  }

  /**
   * Returns a safe SQL expression resolving either a first-class column on
   * `resolved_events` or a JSONB property key (`properties->>$n`).
   */
  fieldExpr(key: string): string {
    const col = FIRST_CLASS_COLUMNS[key];
    if (col !== undefined) {
      return `"${col}"`;
    }
    const keyParam = this.add(key);
    return `("properties"->>${keyParam})`;
  }

  /** Builds a SQL predicate for a single `PropertyFilter`. */
  filterPredicate(filter: PropertyFilter): string {
    const expr = this.fieldExpr(filter.key);
    if (filter.operator === "exact") {
      return `${expr} = ${this.add(filter.value)}`;
    }
    if (filter.operator === "exact_ci") {
      return `LOWER(TRIM(${expr})) = ${this.add(filter.value.trim().toLowerCase())}`;
    }
    if (filter.operator === "neq") {
      return `(${expr} IS NULL OR ${expr} <> ${this.add(filter.value)})`;
    }
    if (filter.operator === "neq_ci") {
      return `LOWER(TRIM(COALESCE(${expr}, ''))) <> ${this.add(filter.value.trim().toLowerCase())}`;
    }
    return `LOWER(COALESCE(${expr}, '')) LIKE ${this.add(`%${filter.value.toLowerCase()}%`)}`;
  }

  /** Appends standard time-window + siteKey + stage + source + property predicates. */
  buildBaseWhere(options: {
    readonly start: Date;
    readonly end: Date;
    readonly siteKey?: string | undefined;
    readonly stage?: string | undefined;
    readonly source?: string | undefined;
    readonly filters?: readonly PropertyFilter[] | undefined;
  }): string {
    const clauses: string[] = [
      `"occurred_at" >= ${this.add(options.start)}`,
      `"occurred_at" <= ${this.add(options.end)}`,
    ];
    if (options.siteKey !== undefined) {
      clauses.push(`"site_key" = ${this.add(options.siteKey)}`);
    }
    if (options.stage !== undefined && options.stage !== "all") {
      clauses.push(`"stage" = ${this.add(options.stage)}`);
    }
    if (options.source !== undefined) {
      clauses.push(`"source" = ${this.add(options.source)}`);
    }
    for (const filter of options.filters ?? []) {
      clauses.push(this.filterPredicate(filter));
    }
    return clauses.join(" AND ");
  }
}

export function toNumber(value: unknown): number {
  if (typeof value === "number") return Number.isFinite(value) ? value : 0;
  if (typeof value === "bigint") return Number(value);
  if (typeof value === "string" && value.length > 0) {
    const parsed = Number(value);
    return Number.isFinite(parsed) ? parsed : 0;
  }
  return 0;
}

export function toNullableNumber(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

export function toIsoString(value: unknown): string {
  if (value instanceof Date) return value.toISOString();
  if (typeof value === "string") {
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? value : parsed.toISOString();
  }
  return new Date(0).toISOString();
}

export function toDateOnlyString(value: unknown): string {
  if (value instanceof Date) return value.toISOString().slice(0, 10);
  if (typeof value === "string") return value.slice(0, 10);
  return "";
}

export function toRecord(value: unknown): Record<string, unknown> {
  return typeof value !== "object" || value === null || Array.isArray(value)
    ? {}
    : Object.fromEntries(Object.entries(value));
}

/**
 * Names the element a friction event hit. The browser client sends its tag,
 * role, and track ID; `selector` covers events that carry a ready-made one.
 */
export const FRICTION_SELECTOR_SQL = `COALESCE(
  "properties"->>'selector',
  NULLIF(CONCAT(
    "properties"->>'tag',
    '[role="' || ("properties"->>'role') || '"]',
    '[data-track="' || ("properties"->>'track_id') || '"]'
  ), ''),
  '(unknown)'
)`;
