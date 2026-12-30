import { randomUUID } from "node:crypto";

type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export const DISCORD_WEB_ORIGIN = "https://discord.com";
export const DISCORD_WEB_REFERER = "https://discord.com/channels/@me";
export const DEFAULT_CLIENT_BUILD_NUMBER = 700_817;

const CHROME_MAJOR = "143";
const CHROME_VERSION = `${CHROME_MAJOR}.0.0.0`;
const DEFAULT_USER_AGENT = `Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${CHROME_VERSION} Safari/537.36`;
const DEFAULT_SEC_CH_UA = `"Google Chrome";v="${CHROME_MAJOR}", "Chromium";v="${CHROME_MAJOR}", "Not A(Brand";v="24"`;
const BUILD_NUMBER_CACHE_TTL_MS = 6 * 60 * 60 * 1000;
const WEB_ASSET_REGEX = /assets\/web\.[\w.-]+\.js/;
const BUILD_NUMBER_REGEX = /buildNumber:"(\d+)"|build_number:"?(\d+)"?/;

export type DiscordClientProperties = {
  readonly os: string;
  readonly browser: string;
  readonly device: string;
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
  readonly client_heartbeat_session_id: string;
  readonly client_app_state: string;
};

let cachedBuildNumber: {
  readonly value: number;
  readonly fetchedAtMs: number;
} | null = null;

export function clearBuildNumberCache(): void {
  cachedBuildNumber = null;
}

export function buildClientProperties(
  buildNumber: number,
  ids?: {
    readonly launchId?: string;
    readonly heartbeatSessionId?: string;
  },
): DiscordClientProperties {
  return {
    os: "Linux",
    browser: "Chrome",
    device: "",
    system_locale: "en-US",
    has_client_mods: false,
    browser_user_agent: DEFAULT_USER_AGENT,
    browser_version: CHROME_VERSION,
    os_version: "",
    referrer: "",
    referring_domain: "",
    referrer_current: "",
    referring_domain_current: "",
    release_channel: "stable",
    client_build_number: buildNumber,
    client_event_source: null,
    client_launch_id: ids?.launchId ?? randomUUID(),
    client_heartbeat_session_id: ids?.heartbeatSessionId ?? randomUUID(),
    client_app_state: "focused",
  };
}

export function encodeSuperProperties(
  properties: DiscordClientProperties,
): string {
  return Buffer.from(JSON.stringify(properties), "utf8").toString("base64");
}

export function buildGatewayUpgradeHeaders(
  properties: DiscordClientProperties,
): Readonly<Record<string, string>> {
  return {
    Origin: DISCORD_WEB_ORIGIN,
    "User-Agent": properties.browser_user_agent,
  };
}

export function buildDiscordRestHeaders(params: {
  readonly properties: DiscordClientProperties;
  readonly token?: string;
  readonly contentType?: string;
}): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: "*/*",
    "Accept-Language": "en-US",
    Origin: DISCORD_WEB_ORIGIN,
    Referer: DISCORD_WEB_REFERER,
    "Sec-CH-UA": DEFAULT_SEC_CH_UA,
    "Sec-CH-UA-Mobile": "?0",
    "Sec-CH-UA-Platform": '"Linux"',
    "Sec-Fetch-Dest": "empty",
    "Sec-Fetch-Mode": "cors",
    "Sec-Fetch-Site": "same-origin",
    "User-Agent": params.properties.browser_user_agent,
    "X-Debug-Options": "bugReporterEnabled",
    "X-Discord-Locale": params.properties.system_locale,
    "X-Discord-Timezone": Intl.DateTimeFormat().resolvedOptions().timeZone,
    "X-Super-Properties": encodeSuperProperties(params.properties),
  };
  if (params.token !== undefined) {
    headers["Authorization"] = params.token;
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
