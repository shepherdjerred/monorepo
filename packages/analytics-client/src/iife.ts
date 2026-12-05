import {
  type AnalyticsBrowserClient,
  type BrowserRuntimeEnv,
  createAnalyticsBrowserClient,
} from "./browser.ts";
import type {
  BrowserDocumentLike,
  BrowserWindowLike,
} from "./browser-lifecycle.ts";
import type { AnalyticsProperties, CaptureOptions } from "./shared.ts";

export type SjAnalyticsGlobal = {
  capture: (
    event: string,
    properties?: AnalyticsProperties,
    options?: CaptureOptions,
  ) => void;
  identify: (distinctId: string) => void;
  reset: () => void;
  getSessionId: () => string;
  getDistinctId: () => string;
  register: (properties: AnalyticsProperties) => void;
  registerForSession: (properties: AnalyticsProperties) => void;
  unregisterForSession: (key: string) => void;
};

export type ScriptElementLike = {
  getAttribute: (name: string) => string | null;
};

function kebabToCamel(input: string): string {
  return input.replaceAll(/-([a-z])/gu, (_match, char: string) =>
    char.toUpperCase(),
  );
}

function readPageKey(
  doc: BrowserDocumentLike,
  pageKeyAttr: string | null,
): string | undefined {
  if (pageKeyAttr === null || pageKeyAttr.trim().length === 0) {
    return undefined;
  }
  const trimmed = pageKeyAttr.trim();
  const stripped = trimmed.startsWith("data-")
    ? trimmed.slice("data-".length)
    : trimmed;
  const camelKey = kebabToCamel(stripped);
  const fromDataset = doc.documentElement.dataset[camelKey];
  if (fromDataset !== undefined && fromDataset.length > 0) {
    return fromDataset;
  }
  const fromAttr = doc.documentElement.getAttribute(`data-${stripped}`);
  return fromAttr !== null && fromAttr.length > 0 ? fromAttr : undefined;
}

function parseAllowedHosts(raw: string | null): readonly string[] | undefined {
  if (raw === null || raw.trim().length === 0) {
    return undefined;
  }
  const hosts = raw
    .split(",")
    .map((host) => host.trim())
    .filter((host) => host.length > 0);
  return hosts.length > 0 ? hosts : undefined;
}

function exposeGlobalApi(
  win: BrowserWindowLike,
  client: AnalyticsBrowserClient,
): SjAnalyticsGlobal {
  const api: SjAnalyticsGlobal = {
    capture: (event, properties, options) => {
      client.capture(event, properties, options);
    },
    identify: (distinctId) => {
      client.identify(distinctId);
    },
    reset: () => {
      client.reset();
    },
    getSessionId: () => client.getSessionId(),
    getDistinctId: () => client.getDistinctId(),
    register: (properties) => {
      client.register(properties);
    },
    registerForSession: (properties) => {
      client.registerForSession(properties);
    },
    unregisterForSession: (key) => {
      client.unregisterForSession(key);
    },
  };
  Reflect.set(win, "sjAnalytics", api);
  return api;
}

function parseBooleanFlag(raw: string | null, defaultValue: boolean): boolean {
  if (raw === null) {
    return defaultValue;
  }
  const normalized = raw.trim().toLowerCase();
  return (
    normalized === "" ||
    normalized === "true" ||
    (normalized !== "false" && defaultValue)
  );
}

function getGlobalWindow(): BrowserWindowLike | undefined {
  return "window" in globalThis ? globalThis.window : undefined;
}

function readRequiredScriptAttrs(script: ScriptElementLike):
  | {
      readonly siteKey: string;
      readonly writeToken: string;
      readonly ingestHost: string;
    }
  | undefined {
  const siteKey = script.getAttribute("data-site")?.trim() ?? "";
  const writeToken = script.getAttribute("data-token")?.trim() ?? "";
  const ingestHost = script.getAttribute("data-ingest")?.trim() ?? "";
  return siteKey.length === 0 ||
    writeToken.length === 0 ||
    ingestHost.length === 0
    ? undefined
    : { siteKey, writeToken, ingestHost };
}

/**
 * Initializes the analytics browser client from a `<script>` element's `data-*`
 * attributes and attaches `window.sjAnalytics`.
 */
export function initAnalyticsFromScript(
  script: ScriptElementLike | null,
  env?: BrowserRuntimeEnv,
): AnalyticsBrowserClient | undefined {
  if (script === null) {
    return undefined;
  }
  const win: BrowserWindowLike | undefined = env?.window ?? getGlobalWindow();
  const doc: BrowserDocumentLike | undefined =
    env?.document ?? (typeof document === "undefined" ? undefined : document);
  if (win === undefined || doc === undefined) {
    return undefined;
  }

  const required = readRequiredScriptAttrs(script);
  if (required === undefined) {
    return undefined;
  }

  const isSpa = parseBooleanFlag(script.getAttribute("data-spa"), false);
  const captureFriction = parseBooleanFlag(
    script.getAttribute("data-friction"),
    true,
  );
  const pageKey = readPageKey(doc, script.getAttribute("data-page-key-attr"));

  const client = createAnalyticsBrowserClient({
    ...required,
    allowedHosts: parseAllowedHosts(script.getAttribute("data-allowed-hosts")),
    capturePageview: isSpa ? "history_change" : true,
    captureFriction,
    initialProperties: {
      site_key: required.siteKey,
      site_hostname: win.location.hostname,
      ...(pageKey === undefined ? {} : { page_key: pageKey }),
    },
    env,
  });

  exposeGlobalApi(win, client);
  return client;
}

if (typeof document !== "undefined" && document.currentScript !== null) {
  initAnalyticsFromScript(document.currentScript);
}
