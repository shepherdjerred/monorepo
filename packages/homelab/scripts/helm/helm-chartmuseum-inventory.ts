import { isTransientError } from "@shepherdjerred/root-scripts/lib/transient.ts";
import { latestPublishedVersion } from "./helm-release-core.ts";

export const CHARTMUSEUM_ORIGIN = "https://charts.tailnet-1a49.ts.net";
export const CHARTMUSEUM_API = `${CHARTMUSEUM_ORIGIN}/api/charts`;
// Allow a full minute for the charts ingress to recover during a release restart.
const INVENTORY_RETRY_DELAYS_MS = [1000, 2000, 4000, 8000, 16_000, 32_000];
const INVENTORY_REQUEST_TIMEOUT_MS = 10_000;
const INVENTORY_RETRY_STATUSES = new Set([502, 503, 504]);

export type ChartMuseumRelease = NonNullable<
  ReturnType<typeof latestPublishedVersion>
>;

function isRetryableTransportFailure(
  error: unknown,
  signal: AbortSignal,
): boolean {
  return (
    !(error instanceof SyntaxError) &&
    (signal.aborted || isTransientError(error))
  );
}

async function waitForInventoryRetry(
  chartName: string,
  failure: string,
  delayMs: number,
): Promise<void> {
  console.warn(
    `ChartMuseum inventory read for ${chartName} failed (${failure}); retrying in ${delayMs.toString()}ms`,
  );
  await Bun.sleep(delayMs);
}

async function readInventory(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  const entries: unknown = response.ok ? await response.json() : undefined;
  return { response, entries };
}

async function discardInventoryBody(response: Response): Promise<void> {
  try {
    await response.body?.cancel();
  } catch {
    // An errored stream can reject cancellation. The response status determines the retry.
  }
}

/** ChartMuseum's newest build-versioned release of a chart; no archive bytes are read. */
export async function fetchChartMuseumRelease(
  chartName: string,
): Promise<ChartMuseumRelease | undefined> {
  const url = `${CHARTMUSEUM_API}/${encodeURIComponent(chartName)}`;
  for (let attempt = 0; ; attempt += 1) {
    const delayMs = INVENTORY_RETRY_DELAYS_MS.at(attempt);
    const signal = AbortSignal.timeout(INVENTORY_REQUEST_TIMEOUT_MS);
    let inventory: Awaited<ReturnType<typeof readInventory>>;
    try {
      inventory = await readInventory(url, signal);
    } catch (error) {
      if (delayMs === undefined || !isRetryableTransportFailure(error, signal))
        throw error;
      await waitForInventoryRetry(
        chartName,
        error instanceof Error ? error.message : String(error),
        delayMs,
      );
      continue;
    }
    const { response, entries } = inventory;
    if (response.status === 404) return undefined;
    if (response.ok) return latestPublishedVersion(entries);
    const failure = `HTTP ${response.status.toString()}`;
    if (delayMs === undefined || !INVENTORY_RETRY_STATUSES.has(response.status))
      throw new Error(
        `ChartMuseum inventory failed for ${chartName}: ${failure}`,
      );
    void discardInventoryBody(response);
    await waitForInventoryRetry(chartName, failure, delayMs);
  }
}
