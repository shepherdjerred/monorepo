import { mergeNetworkEntries, redactTraceBundle } from "#domain/redaction.ts";
import type {
  CaptureMode,
  TraceBundle,
  TrackerBootstrapCache,
} from "#domain/schemas.ts";
import { resolveProjectForUrl } from "#domain/site-routing.ts";
import {
  ContentSnapshotSchema,
  type ContentSnapshot,
  type OverlayOpenPayload,
} from "#shared/messages.ts";
import { BOOTSTRAP_CACHE_TTL_MS } from "#shared/storage-keys.ts";
import { fetchTrackerBootstrap } from "#shared/tracker-api.ts";
import type { TabNetworkBuffer } from "./network-buffer.ts";
import {
  loadBootstrapCache,
  loadSettings,
  saveBootstrapCache,
} from "./storage.ts";

export async function resolveBootstrap(forceRefresh = false): Promise<{
  readonly bootstrap: TrackerBootstrapCache | null;
  readonly reachable: boolean;
}> {
  const settings = await loadSettings();
  const cached = await loadBootstrapCache();
  const fresh =
    !forceRefresh &&
    cached !== null &&
    cached.trackerUrl === settings.trackerUrl.replace(/\/+$/u, "") &&
    Date.now() - Date.parse(cached.fetchedAt) < BOOTSTRAP_CACHE_TTL_MS;

  if (fresh) {
    return { bootstrap: cached, reachable: true };
  }

  try {
    const live = await fetchTrackerBootstrap(settings.trackerUrl, {
      timeoutMs: 4000,
    });
    await saveBootstrapCache(live);
    return { bootstrap: live, reachable: true };
  } catch {
    return { bootstrap: cached, reachable: false };
  }
}

export async function captureVisibleTabPng(windowId: number): Promise<string> {
  return await chrome.tabs.captureVisibleTab(windowId, { format: "png" });
}

export async function getActiveTab(): Promise<chrome.tabs.Tab | undefined> {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  return tab;
}

async function ensureBootstrapInjected(tabId: number): Promise<void> {
  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["content-bootstrap.js"],
    });
  } catch (error: unknown) {
    console.warn("[browser-feedback] bootstrap injection skipped:", error);
  }
}

async function collectTabSnapshot(
  tabId: number,
  fallbackUrl: string,
  fallbackTitle: string,
): Promise<ContentSnapshot> {
  try {
    const response: unknown = await chrome.tabs.sendMessage(tabId, {
      type: "bf:collect-snapshot",
    });
    const parsed = ContentSnapshotSchema.safeParse(response);
    if (parsed.success) return parsed.data;
  } catch (error: unknown) {
    console.warn("[browser-feedback] content snapshot fallback:", error);
  }
  return {
    page: {
      url: fallbackUrl,
      title: fallbackTitle,
      viewport: { width: 0, height: 0 },
      devicePixelRatio: 1,
      scroll: { x: 0, y: 0 },
      userAgent: navigator.userAgent,
      colorScheme: "light",
      timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
      capturedAt: new Date().toISOString(),
    },
    console: [],
    network: [],
  };
}

export async function openFeedbackOnTab(
  tab: chrome.tabs.Tab,
  mode: CaptureMode,
  networkBuffer: TabNetworkBuffer,
): Promise<{ readonly ok: boolean; readonly error?: string }> {
  const tabId = tab.id;
  if (tabId === undefined) {
    return { ok: false, error: "No active browser tab found." };
  }

  let screenshotDataUrl: string | undefined;
  if (mode === "screenshot-page" || mode === "screenshot-area") {
    try {
      screenshotDataUrl = await captureVisibleTabPng(tab.windowId);
    } catch (error: unknown) {
      return {
        ok: false,
        error:
          error instanceof Error
            ? `Cannot capture this page: ${error.message}`
            : "Cannot capture this page.",
      };
    }
  }

  await ensureBootstrapInjected(tabId);
  const [snapshot, settings, bootstrapInfo] = await Promise.all([
    collectTabSnapshot(tabId, tab.url ?? "", tab.title ?? ""),
    loadSettings(),
    resolveBootstrap(false),
  ]);

  const tabNetwork = networkBuffer.entriesForTab(tabId);
  const trace: TraceBundle = redactTraceBundle({
    version: 1,
    capturedAt: new Date().toISOString(),
    page: snapshot.page,
    console: snapshot.console,
    network: mergeNetworkEntries(tabNetwork, snapshot.network),
  });

  const payload: OverlayOpenPayload = {
    type: "bf:open-overlay",
    mode,
    ...(screenshotDataUrl === undefined ? {} : { screenshotDataUrl }),
    trace,
    suggestedProjectSlug: resolveProjectForUrl(
      trace.page.url,
      settings.customRoutes,
    ),
    settings,
    bootstrap: bootstrapInfo.bootstrap,
    trackerReachable: bootstrapInfo.reachable,
  };

  try {
    await chrome.scripting.executeScript({
      target: { tabId },
      files: ["overlay.js"],
    });
    await chrome.tabs.sendMessage(tabId, payload);
    return { ok: true };
  } catch (error: unknown) {
    return {
      ok: false,
      error:
        error instanceof Error
          ? `Cannot open overlay on this page: ${error.message}`
          : "Cannot open overlay on restricted browser pages.",
    };
  }
}
