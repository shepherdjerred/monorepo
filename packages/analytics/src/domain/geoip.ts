export type GeoIpHeaders = {
  readonly cfIpCountry?: string | null | undefined;
  readonly cfIpCity?: string | null | undefined;
};

export type ExtractedGeoIp = {
  readonly countryCode: string | null;
  readonly city: string | null;
};

const IGNORED_COUNTRIES = new Set(["XX", "T1"]);
const ISO_COUNTRY_PATTERN = /^[A-Z]{2}$/u;
const MAX_CITY_LENGTH = 64;

export function stripControlChars(value: string): string {
  let out = "";
  for (const ch of value) {
    const code = ch.codePointAt(0) ?? 0;
    if (code !== 127 && code >= 32) {
      out += ch;
    }
  }
  return out;
}

function sanitizeCountry(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const upper = raw.trim().toUpperCase();
  return !ISO_COUNTRY_PATTERN.test(upper) || IGNORED_COUNTRIES.has(upper)
    ? null
    : upper;
}

function decodeCitySafely(trimmed: string): string {
  try {
    return decodeURIComponent(trimmed);
  } catch {
    return trimmed;
  }
}

function sanitizeCity(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const trimmed = raw.trim();
  if (trimmed.length === 0) return null;
  const decoded = decodeCitySafely(trimmed);
  const cleaned = stripControlChars(decoded).trim().slice(0, MAX_CITY_LENGTH);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Extracts Cloudflare GeoIP headers strictly for browser (`web`) events when
 * GeoIP is not disabled. Never reads, hashes, or returns any IP address.
 */
export function extractGeoIp(options: {
  readonly source: string;
  readonly disableGeoip?: boolean | undefined;
  readonly headers: GeoIpHeaders;
}): ExtractedGeoIp {
  if (options.source !== "web" || options.disableGeoip === true) {
    return { countryCode: null, city: null };
  }
  return {
    countryCode: sanitizeCountry(options.headers.cfIpCountry),
    city: sanitizeCity(options.headers.cfIpCity),
  };
}
