import type { ScopeName } from "#contract/schemas.ts";

export type BrowserCapability =
  | "browse"
  | "evaluate"
  | "networkIntercept"
  | "addInitScript"
  | "fillSecret"
  | "cookies"
  | "download"
  | "upload"
  | "clipboard"
  | "fileScheme"
  | "admin"
  | "manageProfiles"
  | "deleteTemporaryProfile"
  | "heartbeat"
  | "readReports";

export type ScopePolicy = {
  readonly capabilities: ReadonlySet<BrowserCapability>;
  readonly allowedProfilePatterns: readonly RegExp[];
};

/** The anonymous profiles promotion creates for one read and then deletes. */
const TEMPORARY_PROFILE_RE =
  /^storm-public-[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/u;

export function isTemporaryProfileName(name: string): boolean {
  return TEMPORARY_PROFILE_RE.test(name);
}

const ALL_PROFILES = [/.*/u] as const;

export const SCOPE_POLICIES: Readonly<Record<ScopeName, ScopePolicy>> = {
  local: {
    capabilities: new Set<BrowserCapability>([
      "browse",
      "evaluate",
      "networkIntercept",
      "addInitScript",
      "fillSecret",
      "admin",
      "heartbeat",
      "deleteTemporaryProfile",
      "readReports",
    ]),
    allowedProfilePatterns: ALL_PROFILES,
  },
  streambot: {
    capabilities: new Set<BrowserCapability>([
      "browse",
      "networkIntercept",
      "readReports",
    ]),
    allowedProfilePatterns: [/^streambot(?:-[a-z0-9-]+)?$/iu],
  },
  temporal: {
    capabilities: new Set<BrowserCapability>([
      "browse",
      "evaluate",
      "addInitScript",
      "deleteTemporaryProfile",
      "readReports",
    ]),
    // One signed-in profile per promotion account (Reddit's is
    // storm-promotion-reddit), and the anonymous ones.
    allowedProfilePatterns: [
      /^storm-promotion-[a-z\d][\w.-]*$/u,
      TEMPORARY_PROFILE_RE,
    ],
  },
  media: {
    capabilities: new Set<BrowserCapability>([
      "browse",
      "evaluate",
      "readReports",
    ]),
    allowedProfilePatterns: [/^subhd(?:-[\w.-]+)?$/iu],
  },
  bazarr: {
    capabilities: new Set<BrowserCapability>([
      "browse",
      "evaluate",
      "readReports",
    ]),
    allowedProfilePatterns: [/^subhd(?:-[\w.-]+)?$/iu],
  },
  hub: {
    // Operators start and stop profiles from Hub but never drive a page, so
    // this scope has no "browse".
    capabilities: new Set<BrowserCapability>([
      "admin",
      "manageProfiles",
      "readReports",
    ]),
    allowedProfilePatterns: ALL_PROFILES,
  },
  device: {
    capabilities: new Set<BrowserCapability>(["heartbeat"]),
    allowedProfilePatterns: [],
  },
};

export class BrowserPolicyError extends Error {
  constructor(
    readonly code: "FORBIDDEN" | "BAD_REQUEST",
    message: string,
  ) {
    super(message);
    this.name = "BrowserPolicyError";
  }
}

export function assertScopeCapability(
  scope: ScopeName,
  capability: BrowserCapability,
  overrides?: Readonly<Partial<Record<BrowserCapability, boolean>>>,
): void {
  if (overrides?.[capability] === false) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      `Capability "${capability}" is disabled by server policy`,
    );
  }
  const policy = SCOPE_POLICIES[scope];
  if (!policy.capabilities.has(capability)) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      `Scope "${scope}" is not permitted to use capability "${capability}"`,
    );
  }
}

export function assertAllowedProfile(
  scope: ScopeName,
  profileName: string,
): void {
  const policy = SCOPE_POLICIES[scope];
  const allowed = policy.allowedProfilePatterns.some((pattern) =>
    pattern.test(profileName),
  );
  if (!allowed) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      `Scope "${scope}" cannot access profile "${profileName}"`,
    );
  }
}

export type NavigationPolicy = {
  readonly allowedDomains: readonly string[];
  readonly allowFileScheme: boolean;
  readonly blockedLoopbackPorts?: readonly number[] | undefined;
  /** Host names and addresses that no page may load, redirect to or fetch. */
  readonly blockedHosts?: readonly string[] | undefined;
};

export const DEFAULT_NAVIGATION_POLICY: NavigationPolicy = {
  allowedDomains: ["*"],
  allowFileScheme: false,
};

function domainMatches(hostname: string, pattern: string): boolean {
  const normalizedHost = hostname.toLowerCase();
  const normalizedPattern = pattern.trim().toLowerCase();
  if (normalizedPattern === "*") return true;
  if (normalizedPattern.startsWith("*.")) {
    const suffix = normalizedPattern.slice(2);
    return normalizedHost === suffix || normalizedHost.endsWith(`.${suffix}`);
  }
  return normalizedHost === normalizedPattern;
}

/** `name.*.ts.net` matches this machine on any tailnet, as in Chromium's rules. */
function matchesHost(host: string, pattern: string): boolean {
  const [start = "", end] = pattern.split("*");
  return end === undefined
    ? host === pattern
    : host.startsWith(start) && host.endsWith(end);
}

function assertAllowedLoopbackPort(
  parsed: URL,
  protocol: string,
  blockedPorts: readonly number[] | undefined,
): void {
  if (blockedPorts === undefined || blockedPorts.length === 0) return;
  const host = parsed.hostname.toLowerCase();
  const isLoopback =
    host === "127.0.0.1" || host === "localhost" || host === "[::1]";
  if (!isLoopback) return;
  const defaultPort = protocol === "https:" ? 443 : 80;
  const port = parsed.port === "" ? defaultPort : Number(parsed.port);
  if (blockedPorts.includes(port)) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      `Loopback port ${String(port)} is blocked by browser security policy`,
    );
  }
}

export function assertAllowedNavigationUrl(
  rawUrl: string,
  policy: NavigationPolicy = DEFAULT_NAVIGATION_POLICY,
): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new BrowserPolicyError("BAD_REQUEST", `Invalid URL: "${rawUrl}"`);
  }
  const protocol = parsed.protocol.toLowerCase();
  if (protocol === "file:") {
    if (!policy.allowFileScheme) {
      throw new BrowserPolicyError(
        "FORBIDDEN",
        "file:// navigation is disabled by browser security policy",
      );
    }
    return parsed;
  }
  if (protocol !== "http:" && protocol !== "https:") {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      `Blocked navigation protocol "${parsed.protocol}"`,
    );
  }
  const allowed = policy.allowedDomains.some((pattern) =>
    domainMatches(parsed.hostname, pattern),
  );
  if (!allowed) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      `Domain "${parsed.hostname}" is not in allowedDomains`,
    );
  }
  const host = parsed.hostname.toLowerCase().replaceAll(/^\[|\]$|\.$/gu, "");
  if (policy.blockedHosts?.some((entry) => matchesHost(host, entry)) === true) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      `"${parsed.hostname}" is this machine's own site, which the browser may not open`,
    );
  }
  assertAllowedLoopbackPort(parsed, protocol, policy.blockedLoopbackPorts);
  return parsed;
}

const SENSITIVE_QUERY_KEYS =
  /token|secret|key|auth|password|pass|sig|code|session|cookie|credential/iu;

/** Removes embedded credentials and redacts sensitive query values before logs/Hub. */
export function sanitizeUrl(rawUrl: string): string {
  try {
    const parsed = new URL(rawUrl);
    parsed.username = "";
    parsed.password = "";
    for (const [key] of parsed.searchParams) {
      if (SENSITIVE_QUERY_KEYS.test(key)) {
        parsed.searchParams.set(key, "[redacted]");
      }
    }
    return parsed.toString();
  } catch {
    return rawUrl.slice(0, 200);
  }
}
