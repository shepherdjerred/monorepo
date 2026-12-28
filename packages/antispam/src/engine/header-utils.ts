import type { AuthStatus, ParsedAuthResults } from "./types.ts";

const AUTH_STATUS_MAP: Readonly<Record<string, AuthStatus>> = {
  pass: "pass",
  fail: "fail",
  softfail: "softfail",
  neutral: "neutral",
  none: "none",
  temperror: "temperror",
  permerror: "permerror",
};

const TWO_PART_SLDS = new Set(["co", "com", "org", "net", "edu", "gov"]);

function toAuthStatus(raw: string | undefined): AuthStatus {
  if (raw === undefined) {
    return "none";
  }
  return AUTH_STATUS_MAP[raw.trim().toLowerCase()] ?? "unknown";
}

function stripHeaderDelimiters(raw: string): string {
  return raw.replaceAll(/^["<]+|[">]+$/gu, "");
}

/** Extracts lowercased RFC 5322 Message-IDs (inside `<...>`) from a header value. */
export function extractMessageIds(
  headerValue: string | null | undefined,
): string[] {
  if (headerValue === null || headerValue === undefined) {
    return [];
  }
  const ids: string[] = [];
  for (const match of headerValue.matchAll(/<([^<>\s]+)>/gu)) {
    const id = match[1]?.trim().toLowerCase();
    if (id !== undefined && id.length > 0) {
      ids.push(id);
    }
  }
  return ids;
}

/** Extracts a lowercased email address from a header value like `"Name" <a@b.com>` or `a@b.com`. */
export function extractEmailAddress(
  raw: string | null | undefined,
): string | null {
  if (raw === null || raw === undefined) {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const angleMatch = /<([^<>\s@]+@[^<>\s@]+)>/u.exec(trimmed);
  if (angleMatch?.[1] !== undefined) {
    return angleMatch[1].trim().toLowerCase();
  }
  const bareMatch = /([^\s<>(),;"@]+@[^\s<>(),;"@]+)/u.exec(trimmed);
  if (bareMatch?.[1] !== undefined) {
    return bareMatch[1].trim().toLowerCase();
  }
  return null;
}

/** Extracts the lowercased domain part from an email address or header value. */
export function extractDomain(raw: string | null | undefined): string | null {
  const email = extractEmailAddress(raw);
  if (email === null) {
    return null;
  }
  const atIndex = email.lastIndexOf("@");
  if (atIndex === -1 || atIndex === email.length - 1) {
    return null;
  }
  return email.slice(atIndex + 1).toLowerCase();
}

/** Returns the rightmost two labels (or full domain if <= 2 labels) for simple organizational alignment. */
export function getOrganizationalDomain(domain: string): string {
  const clean = domain.trim().toLowerCase().replace(/\.+$/u, "");
  const parts = clean.split(".").filter((part) => part.length > 0);
  if (parts.length <= 2) {
    return parts.join(".");
  }
  const secondLevel = parts.at(-2) ?? "";
  const tld = parts.at(-1) ?? "";
  if (tld.length === 2 && TWO_PART_SLDS.has(secondLevel) && parts.length >= 3) {
    return parts.slice(-3).join(".");
  }
  return parts.slice(-2).join(".");
}

/** Returns true if `candidate` is equal to `target` or a strict subdomain of `target`. */
export function isSameOrSubdomain(candidate: string, target: string): boolean {
  const c = candidate.trim().toLowerCase().replace(/\.+$/u, "");
  const t = target.trim().toLowerCase().replace(/\.+$/u, "");
  return c === t || c.endsWith(`.${t}`);
}

type MutableAuthState = {
  spf: AuthStatus;
  dkim: AuthStatus;
  dmarc: AuthStatus;
  dkimDomains: string[];
  spfDomain: string | null;
};

function parseSpfSegment(segment: string, state: MutableAuthState): void {
  const spfMatch = /\bspf=([a-z]+)/iu.exec(segment);
  if (spfMatch?.[1] === undefined) {
    return;
  }
  const status = toAuthStatus(spfMatch[1]);
  if (status === "pass" || state.spf === "none") {
    state.spf = status;
  }
  const mailfromMatch = /\bsmtp\.mailfrom=([^\s;()]+)/iu.exec(segment);
  if (mailfromMatch?.[1] === undefined) {
    const heloMatch = /\bsmtp\.helo=([^\s;()]+)/iu.exec(segment);
    if (state.spfDomain === null && heloMatch?.[1] !== undefined) {
      state.spfDomain = stripHeaderDelimiters(heloMatch[1]).toLowerCase();
    }
    return;
  }
  const rawMailfrom = stripHeaderDelimiters(mailfromMatch[1]);
  state.spfDomain = extractDomain(rawMailfrom) ?? rawMailfrom.toLowerCase();
}

function parseDkimSegment(segment: string, state: MutableAuthState): void {
  const dkimMatch = /\bdkim=([a-z]+)/iu.exec(segment);
  if (dkimMatch?.[1] === undefined) {
    return;
  }
  const status = toAuthStatus(dkimMatch[1]);
  if (status === "pass" || state.dkim === "none") {
    state.dkim = status;
  }
  const headerDMatch = /\bheader\.d=([^\s;()]+)/iu.exec(segment);
  if (status === "pass" && headerDMatch?.[1] !== undefined) {
    const dDomain = stripHeaderDelimiters(headerDMatch[1]).toLowerCase();
    if (!state.dkimDomains.includes(dDomain)) {
      state.dkimDomains.push(dDomain);
    }
  }
}

function parseDmarcSegment(segment: string, state: MutableAuthState): void {
  const dmarcMatch = /\bdmarc=([a-z]+)/iu.exec(segment);
  if (dmarcMatch?.[1] === undefined) {
    return;
  }
  const status = toAuthStatus(dmarcMatch[1]);
  if (status === "pass" || state.dmarc === "none") {
    state.dmarc = status;
  }
}

/** Parses an RFC 8601 `Authentication-Results` header into structured SPF/DKIM/DMARC verdicts. */
export function parseAuthenticationResults(
  header: string | null | undefined,
): ParsedAuthResults {
  if (header === null || header === undefined || header.trim().length === 0) {
    return {
      spf: "none",
      dkim: "none",
      dmarc: "none",
      dkimDomains: [],
      spfDomain: null,
      summary: "spf=none dkim=none dmarc=none",
    };
  }

  const state: MutableAuthState = {
    spf: "none",
    dkim: "none",
    dmarc: "none",
    dkimDomains: [],
    spfDomain: null,
  };

  for (const segment of header.split(";")) {
    const trimmed = segment.trim();
    if (trimmed.length === 0) {
      continue;
    }
    parseSpfSegment(trimmed, state);
    parseDkimSegment(trimmed, state);
    parseDmarcSegment(trimmed, state);
  }

  return {
    spf: state.spf,
    dkim: state.dkim,
    dmarc: state.dmarc,
    dkimDomains: state.dkimDomains,
    spfDomain: state.spfDomain,
    summary: `spf=${state.spf} dkim=${state.dkim} dmarc=${state.dmarc}`,
  };
}

function extractNumericSpamScore(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value === "string") {
    const num = Number.parseFloat(value.trim());
    if (Number.isFinite(num)) {
      return num;
    }
  }
  return null;
}

function extractStatusSpamScore(value: unknown): number | null {
  if (typeof value !== "string") {
    return null;
  }
  const scoreMatch = /\bscore=([-+]?\d+(?:\.\d+)?)/iu.exec(value);
  if (scoreMatch?.[1] === undefined) {
    return null;
  }
  const num = Number.parseFloat(scoreMatch[1]);
  return Number.isFinite(num) ? num : null;
}

/** Parses numeric X-Spam-Score from `xSpamHeadersJson` if present. */
export function parseXSpamScore(
  xSpamHeadersJson: string | null | undefined,
): number | null {
  if (
    xSpamHeadersJson === null ||
    xSpamHeadersJson === undefined ||
    xSpamHeadersJson.trim().length === 0
  ) {
    return null;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(xSpamHeadersJson);
  } catch {
    return null;
  }

  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return null;
  }

  for (const [key, value] of Object.entries(parsed)) {
    const lowerKey = key.toLowerCase();
    if (lowerKey === "x-spam-score" || lowerKey === "x-spam-level-score") {
      const score = extractNumericSpamScore(value);
      if (score !== null) {
        return score;
      }
    } else if (lowerKey === "x-spam-status") {
      const score = extractStatusSpamScore(value);
      if (score !== null) {
        return score;
      }
    }
  }

  return null;
}
