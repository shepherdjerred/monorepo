import type { ProviderCredentials } from "@shepherdjerred/llm-runtime";

/**
 * The production image holds one executable and no Bun, so it checks itself:
 * `storm-brain --smoke` starts the real listeners and probes them.
 */
const APP = "http://127.0.0.1:18794";
const METRICS = "http://127.0.0.1:18795";

export const SMOKE_ENVIRONMENT = {
  HOST: "127.0.0.1",
  FEATURE_FLAGS_MODE: "disabled",
  METRICS_PORT: "18795",
  STORM_BRAIN_BEARER_TOKEN: "smoke-brain-token-that-is-long-enough",
  PORT: "18794",
} as const;

export const SMOKE_CREDENTIALS: ProviderCredentials = {
  gateway: { url: "http://127.0.0.1:18799", apiKey: "gw_smoke_dummy" },
};

async function fetchOk(url: string): Promise<string> {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  if (!response.ok) {
    throw new Error(`Smoke: ${url} returned ${String(response.status)}`);
  }
  return response.text();
}

export async function probeListeners(): Promise<void> {
  await fetchOk(`${APP}/readyz`);
  const metrics = await fetchOk(`${METRICS}/metrics`);
  if (!metrics.includes("storm_brain_requests_total")) {
    throw new Error("Smoke: request metrics are missing");
  }
}
