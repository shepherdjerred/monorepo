import { MAX_NETWORK_ENTRIES, redactUrl } from "#domain/redaction.ts";
import type { NetworkEntry } from "#domain/schemas.ts";

type InflightRequest = {
  readonly id: string;
  readonly tabId: number;
  readonly url: string;
  readonly method: string;
  readonly type: string;
  readonly startedAt: number;
  readonly timestamp: string;
  readonly initiator?: string;
};

type RequestBaseDetails = {
  readonly requestId: string;
  readonly tabId: number;
  readonly url: string;
  readonly method: string;
  readonly type: string;
  readonly timeStamp: number;
  readonly initiator?: string;
};

function resolveInitiator(
  inflightInitiator: string | undefined,
  detailInitiator: string | undefined,
): string | undefined {
  if (inflightInitiator !== undefined) return inflightInitiator;
  return detailInitiator === undefined ? undefined : redactUrl(detailInitiator);
}

/**
 * Passive per-tab ring buffer backed by non-blocking `chrome.webRequest`
 * events. Automatically scoped by Chrome to declared `host_permissions`.
 */
export class TabNetworkBuffer {
  readonly #byTab = new Map<number, NetworkEntry[]>();
  readonly #inflight = new Map<string, InflightRequest>();

  recordStart(details: RequestBaseDetails): void {
    if (details.tabId < 0) return;
    this.#inflight.set(details.requestId, {
      id: `wr-${details.requestId}`,
      tabId: details.tabId,
      url: redactUrl(details.url),
      method: details.method.toUpperCase(),
      type: details.type,
      startedAt: details.timeStamp,
      timestamp: new Date(details.timeStamp).toISOString(),
      ...(details.initiator === undefined
        ? {}
        : { initiator: redactUrl(details.initiator) }),
    });
    if (this.#inflight.size > 2000) {
      const oldestKey = this.#inflight.keys().next().value;
      if (oldestKey !== undefined) {
        this.#inflight.delete(oldestKey);
      }
    }
  }

  recordComplete(
    details: RequestBaseDetails & {
      readonly statusCode: number;
      readonly statusLine?: string;
    },
  ): void {
    if (details.tabId < 0) return;
    const base = this.#takeBaseEntry(details);
    this.#push(details.tabId, {
      ...base,
      statusCode: details.statusCode,
      ...(details.statusLine === undefined
        ? {}
        : { statusText: details.statusLine }),
      failed: details.statusCode >= 400,
    });
  }

  recordError(details: RequestBaseDetails & { readonly error: string }): void {
    if (details.tabId < 0) return;
    const base = this.#takeBaseEntry(details);
    // Chrome emits internal cache-miss probes via onErrorOccurred immediately
    // before issuing the real network fetch; they are not real request errors.
    if (details.error === "net::ERR_CACHE_MISS") return;
    this.#push(details.tabId, {
      ...base,
      statusCode: null,
      error: details.error,
      failed: true,
    });
  }

  entriesForTab(tabId: number): NetworkEntry[] {
    return [...(this.#byTab.get(tabId) ?? [])];
  }

  clearTab(tabId: number): void {
    this.#byTab.delete(tabId);
    for (const [key, value] of this.#inflight) {
      if (value.tabId === tabId) {
        this.#inflight.delete(key);
      }
    }
  }

  #takeBaseEntry(
    details: RequestBaseDetails,
  ): Omit<NetworkEntry, "statusCode" | "statusText" | "error" | "failed"> {
    const inflight = this.#inflight.get(details.requestId);
    this.#inflight.delete(details.requestId);
    const durationMs =
      inflight === undefined
        ? undefined
        : Math.max(0, Math.round(details.timeStamp - inflight.startedAt));
    const initiator = resolveInitiator(inflight?.initiator, details.initiator);
    return {
      id: inflight?.id ?? `wr-${details.requestId}`,
      timestamp:
        inflight?.timestamp ?? new Date(details.timeStamp).toISOString(),
      url: inflight?.url ?? redactUrl(details.url),
      method: inflight?.method ?? details.method.toUpperCase(),
      type: inflight?.type ?? details.type,
      ...(durationMs === undefined ? {} : { durationMs }),
      ...(initiator === undefined ? {} : { initiator }),
      source: "webRequest",
    };
  }

  #push(tabId: number, entry: NetworkEntry): void {
    const list = this.#byTab.get(tabId) ?? [];
    list.push(entry);
    if (list.length > MAX_NETWORK_ENTRIES) {
      list.splice(0, list.length - MAX_NETWORK_ENTRIES);
    }
    this.#byTab.set(tabId, list);
  }
}
