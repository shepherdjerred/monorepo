/**
 * The production image holds one executable and no Bun, so it checks itself:
 * `storm-account --smoke` starts the real listeners and probes them.
 */
const PUBLIC = "http://127.0.0.1:17424";
const INTERNAL = "http://127.0.0.1:17425";
const METRICS = "http://127.0.0.1:17426";

export const SMOKE_ENVIRONMENT = {
  HOST: "127.0.0.1",
  PORT: "17424",
  STORM_ACCOUNT_INTERNAL_PORT: "17425",
  STORM_ACCOUNT_METRICS_PORT: "17426",
  STORM_ACCOUNT_PUBLIC_ORIGIN: PUBLIC,
  STORM_ACCOUNT_DATABASE_PATH: ":memory:",
  STORM_ACCOUNT_LOGIN_HMAC_KEY: "A".repeat(43),
  STORM_ACCOUNT_INTERNAL_TOKEN: "test-only-account-smoke-bearer-token",
  FEATURE_FLAGS_MODE: "disabled",
} as const;

async function fetchOk(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok)
    throw new Error(`Smoke: ${url} returned ${String(response.status)}`);
  return response.text();
}

export async function probeListeners(): Promise<void> {
  await Promise.all(
    [PUBLIC, INTERNAL, METRICS].map((origin) => fetchOk(`${origin}/healthz`)),
  );
  const page = await fetchOk(`${PUBLIC}/settings`);
  if (!page.includes('<div id="root"></div>'))
    throw new Error("Smoke: the settings page has no root element");
  const asset = /src="(?<path>[^"]+\.js)"/u.exec(page)?.groups?.["path"];
  if (asset === undefined)
    throw new Error("Smoke: the settings page links no script");
  await fetchOk(new URL(asset, PUBLIC).href);
  const metrics = await fetchOk(`${METRICS}/metrics`);
  if (!metrics.includes("storm_account_http_requests_total"))
    throw new Error("Smoke: request metrics are missing");
}
