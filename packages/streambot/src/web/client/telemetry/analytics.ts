import type {
  AnalyticsBrowserClient,
  createAnalyticsBrowserClient,
} from "@shepherdjerred/analytics-client/browser";
import { ANALYTICS_SITE } from "@shepherdjerred/streambot/web/shared/analytics-site.ts";
import type { TelemetryEvent } from "./events.ts";
import { analyticsConfig } from "./analytics-config.ts";
import { productionHost, trackingAllowed } from "./privacy.ts";

/**
 * Product analytics for the web remote, backed by our first-party ingest at `https://t.sjer.red`.
 *
 * The client is loaded only on the registered production host, for a signed-in viewer whose
 * `/api/me` carries an `analyticsId` (the server's usage-analytics flag is on) and whose browser
 * sends neither Do Not Track nor Global Privacy Control; otherwise nothing is loaded and nothing
 * is sent. The distinct id is that random `analyticsId`, the same one the server's usage events
 * use, never a Discord id.
 */

type Pending = Pick<TelemetryEvent, "event" | "properties">;
/** Events held while the client module loads; a few seconds of clicks at most. */
const MAX_PENDING = 50;
type State =
  | { readonly status: "off" }
  | { readonly status: "loading"; readonly queue: Pending[] }
  | { readonly status: "on"; readonly client: AnalyticsBrowserClient };

let state: State = { status: "off" };

function browserAllowsTracking(): boolean {
  return trackingAllowed({
    doNotTrack: navigator.doNotTrack,
    windowDoNotTrack: Reflect.get(globalThis, "doNotTrack"),
    globalPrivacyControl: Reflect.get(navigator, "globalPrivacyControl"),
  });
}

async function load(analyticsId: string, queue: Pending[]): Promise<void> {
  const siteOrigin = location.origin;
  let createClient: typeof createAnalyticsBrowserClient;
  try {
    ({ createAnalyticsBrowserClient: createClient } =
      await import("@shepherdjerred/analytics-client/browser"));
  } catch {
    // The chunk is first-party; a failed download means the page is going away or offline.
    state = { status: "off" };
    return;
  }
  const client = createClient(analyticsConfig(analyticsId, siteOrigin));
  // Bootstrap only applies to a browser with no stored identity. A browser that still holds
  // another viewer's identity is reset first so two people never merge into one.
  if (client.getDistinctId() !== analyticsId) {
    if (client.isIdentified()) client.reset();
    client.identify(analyticsId);
  }
  state = { status: "on", client };
  for (const pending of queue)
    client.capture(pending.event, pending.properties);
}

/** Loads first-party analytics for this viewer once, when the browser allows it. */
export function startAnalytics(analyticsId: string): void {
  if (
    state.status !== "off" ||
    !productionHost(location.host, ANALYTICS_SITE.hostname) ||
    !browserAllowsTracking()
  )
    return;
  const queue: Pending[] = [];
  state = { status: "loading", queue };
  void load(analyticsId, queue);
}

/** Sends one event; held while the client loads, dropped when analytics is off. */
export function capture(telemetry: TelemetryEvent): void {
  switch (state.status) {
    case "off":
      return;
    case "loading":
      if (state.queue.length >= MAX_PENDING) return;
      state.queue.push({
        event: telemetry.event,
        properties: telemetry.properties,
      });
      return;
    case "on":
      state.client.capture(telemetry.event, telemetry.properties);
  }
}
