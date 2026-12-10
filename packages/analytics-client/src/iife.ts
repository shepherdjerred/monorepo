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
  readonly dataset: Readonly<Record<string, string | undefined>>;
  getAttribute: (name: string) => string | null;
};

function kebabToCamel(input: string): string {
  return input.replaceAll(/-([a-z])/gu, (_match, char: string) =>
    char.toUpperCase(),
  );
}

function readPageKey(
  doc: BrowserDocumentLike,
  pageKeyAttr: string | undefined,
): string | undefined {
  if (pageKeyAttr === undefined || pageKeyAttr.trim().length === 0) {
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

function parseAllowedHosts(
  raw: string | undefined,
): readonly string[] | undefined {
  if (raw === undefined || raw.trim().length === 0) {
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

function parseBooleanFlag(
  raw: string | undefined,
  defaultValue: boolean,
): boolean {
  if (raw === undefined) {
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
  const siteKey = script.dataset["site"]?.trim() ?? "";
  const writeToken = script.dataset["token"]?.trim() ?? "";
  const ingestHost = script.dataset["ingest"]?.trim() ?? "";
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

  const isSpa = parseBooleanFlag(script.dataset["spa"], false);
  const captureFriction = parseBooleanFlag(script.dataset["friction"], true);
  const pageKey = readPageKey(doc, script.dataset["pageKeyAttr"]);

  const client = createAnalyticsBrowserClient({
    ...required,
    allowedHosts: parseAllowedHosts(script.dataset["allowedHosts"]),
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
