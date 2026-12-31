import { randomUUID } from "node:crypto";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const DISCORD_WEB_ORIGIN = "https://discord.com";
export const DISCORD_WEB_REFERER = "https://discord.com/channels/@me";
export const DEFAULT_CLIENT_BUILD_NUMBER = 700_817;

export type DiscordClientProfileName =
  | "chrome"
  | "safari"
  | "firefox"
  | "edge"
  | "discord_desktop";

export type DiscordClientProfileSpec = {
  readonly name: DiscordClientProfileName;
  readonly os: string;
  readonly osVersion: string;
  readonly browser: string;
  readonly browserVersion: string;
  readonly userAgent: string;
  readonly secChUa: string | null;
  readonly secChUaPlatform: string | null;
  readonly extraProperties?: Readonly<Record<string, string | number>>;
};

const CHROME_MAJOR = "156";
const CHROME_VERSION = `${CHROME_MAJOR}.0.0.0`;
const DEFAULT_USER_AGENT = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VERSION} Safari/537.36`;

export const CLIENT_PROFILES: Readonly<
  Record<DiscordClientProfileName, DiscordClientProfileSpec>
> = {
  chrome: {
    name: "chrome",
    os: "Linux",
    osVersion: "",
    browser: "Chrome",
    browserVersion: CHROME_VERSION,
    userAgent: DEFAULT_USER_AGENT,
    secChUa: `"Google Chrome";v="${CHROME_MAJOR}", "Chromium";v="${CHROME_MAJOR}", "Not:A-Brand";v="8"`,
    secChUaPlatform: '"Linux"',
  },
  safari: {
    name: "safari",
    os: "Mac OS X",
    osVersion: "10.15.7",
    browser: "Safari",
    browserVersion: "26.4",
    userAgent:
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.4 Safari/605.1.15",
    secChUa: null,
    secChUaPlatform: null,
  },
  firefox: {
    name: "firefox",
    os: "Linux",
    osVersion: "",
    browser: "Firefox",
    browserVersion: "151.0",
    userAgent:
      "Mozilla/5.0 (X11; Linux x86_64; rv:151.0) Gecko/20100101 Firefox/151.0",
    secChUa: null,
    secChUaPlatform: null,
  },
  edge: {
    name: "edge",
    os: "Windows",
    osVersion: "10",
    browser: "Edge",
    browserVersion: "148.0.0.0",
    userAgent:
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/148.0.0.0 Safari/537.36 Edg/148.0.0.0",
    secChUa:
      '"Chromium";v="148", "Microsoft Edge";v="148", "Not/A)Brand";v="99"',
    secChUaPlatform: '"Windows"',
  },
  discord_desktop: {
    name: "discord_desktop",
    os: "Linux",
    osVersion: "",
    browser: "Discord Client",
    browserVersion: CHROME_VERSION,
    userAgent: `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) discord/1.0.9275 Chrome/${CHROME_VERSION} Electron/44.13.2 Safari/537.36`,
    secChUa: null,
    secChUaPlatform: null,
    extraProperties: {
      client_version: "1.0.9275",
      native_build_number: 101_989,
      os_arch: "x64",
    },
  },
};

const BUILD_NUMBER_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const WEB_ASSET_REGEX = /assets\/web\.[\w.-]+\.js/;
const BUILD_NUMBER_REGEX = /buildNumber:"(\d+)"|build_number:"?(\d+)"?/;

export type DiscordClientProperties = {
  readonly os: string;
  readonly browser: string;
  readonly device: string;
  readonly device_model_name: string;
  readonly system_locale: string;
  readonly has_client_mods: boolean;
  readonly browser_user_agent: string;
  readonly browser_version: string;
  readonly os_version: string;
  readonly referrer: string;
  readonly referring_domain: string;
  readonly referrer_current: string;
  readonly referring_domain_current: string;
  readonly release_channel: string;
  readonly client_build_number: number;
  readonly client_event_source: null;
  readonly client_launch_id: string;
  readonly launch_signature: string;
  readonly client_heartbeat_session_id: string;
  readonly client_app_state: string;
  readonly client_version?: string;
  readonly native_build_number?: number;
  readonly os_arch?: string;
};

let cachedBuildNumber: {
  readonly value: number;
  readonly fetchedAtMs: number;
} | null = null;

export function clearBuildNumberCache(): void {
  cachedBuildNumber = null;
}

export function getClientProfile(
  profile: DiscordClientProfileName = "chrome",
): DiscordClientProfileSpec {
  return CLIENT_PROFILES[profile];
}

export function buildClientProperties(
  buildNumber: number,
  options?: {
    readonly profile?: DiscordClientProfileName;
    readonly launchId?: string;
    readonly launchSignature?: string;
    readonly heartbeatSessionId?: string;
  },
): DiscordClientProperties {
  const spec = getClientProfile(options?.profile ?? "chrome");
  return {
    os: spec.os,
    browser: spec.browser,
    device: "",
    device_model_name: "",
    system_locale: "en-US",
    has_client_mods: false,
    browser_user_agent: spec.userAgent,
    browser_version: spec.browserVersion,
    os_version: spec.osVersion,
    referrer: "",
    referring_domain: "",
    referrer_current: "",
    referring_domain_current: "",
    release_channel: "stable",
    client_build_number: buildNumber,
    client_event_source: null,
    client_launch_id: options?.launchId ?? randomUUID(),
    launch_signature: options?.launchSignature ?? randomUUID(),
    client_heartbeat_session_id: options?.heartbeatSessionId ?? randomUUID(),
    client_app_state: "focused",
    ...spec.extraProperties,
  };
}

export function encodeSuperProperties(
  properties: DiscordClientProperties,
): string {
  return Buffer.from(JSON.stringify(properties), "utf8").toString("base64");
}

function profileForProperties(
  properties: DiscordClientProperties,
  explicit?: DiscordClientProfileName,
): DiscordClientProfileSpec {
  if (explicit !== undefined) return CLIENT_PROFILES[explicit];
  for (const spec of Object.values(CLIENT_PROFILES)) {
    if (spec.browser === properties.browser) return spec;
  }
  return CLIENT_PROFILES.chrome;
}

export function buildGatewayUpgradeHeaders(
  properties: DiscordClientProperties,
): Readonly<Record<string, string>> {
  return {
    "Accept-Language": "en-US,en;q=0.9",
    "Cache-Control": "no-cache",
    Origin: DISCORD_WEB_ORIGIN,
    Pragma: "no-cache",
    "User-Agent": properties.browser_user_agent,
  };
}

/**
 * Minimal REST headers WITHOUT `X-Super-Properties` or client hints.
 * Safe for inspecting tokens or initiating `/auth/handoff` regardless of which
 * browser/client minted the token (Discord only enforces browser-binding when
 * `X-Super-Properties.browser` is present).
 */
export function buildMinimalDiscordHeaders(params: {
  readonly token: string;
  readonly contentType?: string;
}): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "*/*",
    "Accept-Language": "en-US",
    Authorization: params.token,
    "User-Agent": DEFAULT_USER_AGENT,
    "X-Debug-Options": "bugReporterEnabled",
    "X-Discord-Locale": "en-US",
  };
  if (params.contentType !== undefined) {
    headers["Content-Type"] = params.contentType;
  }
  return headers;
}

export function buildDiscordRestHeaders(params: {
  readonly properties: DiscordClientProperties;
  readonly profile?: DiscordClientProfileName;
  readonly token?: string;
  readonly contentType?: string;
}): Record<string, string> {
  const spec = profileForProperties(params.properties, params.profile);
  const headers: Record<string, string> = {
    Accept: "*/*",
    "Accept-Language": "en-US,en;q=0.9",
    Origin: DISCORD_WEB_ORIGIN,
    Referer: DISCORD_WEB_REFERER,
    "Sec-Fetch-Dest": "empty",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "same-origin",
    "User-Agent": params.properties.browser_user_agent,
    "X-Debug-Options": "bugReporterEnabled",
    "X-Discord-Locale": params.properties.system_locale,
    "X-Discord-Timezone": Intl.DateTimeFormat().resolvedOptions().timeZone,
    "X-Super-Properties": encodeSuperProperties(params.properties),
  };
  if (spec.secChUa !== null) {
    headers["Sec-CH-UA"] = spec.secChUa;
    headers["Sec-CH-UA-Mobile"] = "?0";
    if (spec.secChUaPlatform !== null) {
      headers["Sec-CH-UA-Platform"] = spec.secChUaPlatform;
    }
  }
  if (params.token !== undefined) {
    headers["Authorization"] = params.token;
    headers["X-Discord-TC"] = "sl-v1";
  }
  if (params.contentType !== undefined) {
    headers["Content-Type"] = params.contentType;
  }
  return headers;
}

async function scrapeClientBuildNumber(fetchFn: FetchLike): Promise<number> {
  const loginRes = await fetchFn(`${DISCORD_WEB_ORIGIN}/login`, {
    headers: { "User-Agent": DEFAULT_USER_AGENT },
  });
  if (!loginRes.ok) {
    throw new Error(
      `Discord login page returned HTTP ${String(loginRes.status)}`,
    );
  }
  const html = await loginRes.text();
  const assetMatch = WEB_ASSET_REGEX.exec(html);
  if (assetMatch === null) {
    throw new Error("Discord web bundle asset path not found in /login HTML");
  }

  const bundleRes = await fetchFn(`${DISCORD_WEB_ORIGIN}/${assetMatch[0]}`, {
    headers: { "User-Agent": DEFAULT_USER_AGENT },
  });
  if (!bundleRes.ok) {
    throw new Error(
      `Discord web bundle returned HTTP ${String(bundleRes.status)}`,
    );
  }
  const bundleJs = await bundleRes.text();
  const buildMatch = BUILD_NUMBER_REGEX.exec(bundleJs);
  const rawNumber = buildMatch?.[1] ?? buildMatch?.[2];
  const parsed =
    rawNumber === undefined ? Number.NaN : Number.parseInt(rawNumber, 10);
  if (!Number.isInteger(parsed) || parsed < 100_000) {
    throw new Error("Discord client build_number not found in web bundle");
  }
  return parsed;
}

export async function resolveLiveClientBuildNumber(params?: {
  readonly fetchImpl?: FetchLike;
  readonly now?: () => number;
  readonly bypassCache?: boolean;
  readonly onFallback?: (error: Error) => void;
}): Promise<number> {
  const nowFn = params?.now ?? (() => Date.now());
  const now = nowFn();
  if (
    cachedBuildNumber !== null &&
    params?.bypassCache !== true &&
    now - cachedBuildNumber.fetchedAtMs < BUILD_NUMBER_CACHE_TTL_MS
  ) {
    return cachedBuildNumber.value;
  }

  const fetchFn: FetchLike =
    params?.fetchImpl ?? ((input, init) => fetch(input, init));

  try {
    const parsed = await scrapeClientBuildNumber(fetchFn);
    cachedBuildNumber = { value: parsed, fetchedAtMs: now };
    return parsed;
  } catch (error) {
    const err =
      error instanceof Error
        ? error
        : new Error("Failed to resolve Discord client build number", {
            cause: error,
          });
    params?.onFallback?.(err);
    return DEFAULT_CLIENT_BUILD_NUMBER;
  }
}
