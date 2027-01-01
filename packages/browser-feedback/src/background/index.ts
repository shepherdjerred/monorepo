import {
  BackgroundRequestSchema,
  type BackgroundRequest,
  type ExtensionStateSnapshot,
} from "#shared/messages.ts";
import { fetchTrackerBootstrap } from "#shared/tracker-api.ts";
import {
  captureVisibleTabPng,
  getActiveTab,
  openFeedbackOnTab,
  resolveBootstrap,
} from "./capture.ts";
import { TabNetworkBuffer } from "./network-buffer.ts";
import {
  deleteDraft,
  loadDrafts,
  loadRecentSubmissions,
  loadSettings,
  saveSettings,
  upsertDraft,
} from "./storage.ts";
import { submitFeedbackToTracker } from "./submit.ts";

const MENU_ROOT = "bf-root";
const MENU_TEXT = "bf-text";
const MENU_SCREENSHOT_PAGE = "bf-screenshot-page";
const MENU_SCREENSHOT_AREA = "bf-screenshot-area";

const networkBuffer = new TabNetworkBuffer();

function extensionVersion(): string {
  return chrome.runtime.getManifest().version;
}

function registerContextMenus(): void {
  chrome.contextMenus.removeAll(() => {
    const contexts: [
      `${chrome.contextMenus.ContextType}`,
      ...`${chrome.contextMenus.ContextType}`[],
    ] = ["page", "selection", "image", "link", "editable"];
    chrome.contextMenus.create({ id: MENU_ROOT, title: "Feedback", contexts });
    chrome.contextMenus.create({
      id: MENU_TEXT,
      parentId: MENU_ROOT,
      title: "Text comment",
      contexts,
    });
    chrome.contextMenus.create({
      id: MENU_SCREENSHOT_PAGE,
      parentId: MENU_ROOT,
      title: "Screenshot (page)",
      contexts,
    });
    chrome.contextMenus.create({
      id: MENU_SCREENSHOT_AREA,
      parentId: MENU_ROOT,
      title: "Screenshot (area)",
      contexts,
    });
  });
}

async function handleCaptureVisible(
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  const activeTab = sender.tab ?? (await getActiveTab());
  const windowId = activeTab?.windowId;
  if (windowId === undefined) {
    return { ok: false, error: "No active window" };
  }
  try {
    const dataUrl = await captureVisibleTabPng(windowId);
    return { ok: true, screenshotDataUrl: dataUrl };
  } catch (error: unknown) {
    return {
      ok: false,
      error:
        error instanceof Error ? error.message : "Screenshot capture failed",
    };
  }
}

async function handleRetryDraft(draftId: string): Promise<unknown> {
  const drafts = await loadDrafts();
  const draft = drafts.find((item) => item.id === draftId);
  if (draft === undefined) {
    return { ok: false, error: "Draft not found", offline: false };
  }
  return await submitFeedbackToTracker(
    {
      type: "bf:submit",
      draftId: draft.id,
      mode: draft.mode,
      title: draft.title,
      comment: draft.comment,
      kind: draft.kind,
      urgency: draft.urgency,
      projectSlug: draft.projectSlug,
      includeScreenshot: draft.includeScreenshot,
      includeConsole: draft.includeConsole,
      includeNetwork: draft.includeNetwork,
      includePageContext: draft.includePageContext,
      ...(draft.screenshotDataUrl === undefined
        ? {}
        : { screenshotDataUrl: draft.screenshotDataUrl }),
      annotations: draft.annotations,
      trace: draft.trace,
    },
    extensionVersion(),
  );
}

async function handleTestConnection(trackerUrl: string): Promise<unknown> {
  try {
    const live = await fetchTrackerBootstrap(trackerUrl, { timeoutMs: 5000 });
    return {
      ok: true,
      projectCount: live.projects.length,
      labelCount: live.labels.length,
    };
  } catch (error: unknown) {
    return {
      ok: false,
      error: error instanceof Error ? error.message : "Could not reach Tracker",
    };
  }
}

async function handleBackgroundRequest(
  message: BackgroundRequest,
  sender: chrome.runtime.MessageSender,
): Promise<unknown> {
  switch (message.type) {
    case "bf:submit": {
      return await submitFeedbackToTracker(message, extensionVersion());
    }
    case "bf:save-draft": {
      await upsertDraft(message.draft);
      return { ok: true, draftId: message.draft.id };
    }
    case "bf:capture-visible": {
      return await handleCaptureVisible(sender);
    }
    case "bf:get-bootstrap": {
      return await resolveBootstrap(message.forceRefresh === true);
    }
    case "bf:get-state": {
      const [settings, bootstrapInfo, recent, drafts] = await Promise.all([
        loadSettings(),
        resolveBootstrap(false),
        loadRecentSubmissions(),
        loadDrafts(),
      ]);
      const state: ExtensionStateSnapshot = {
        settings,
        bootstrap: bootstrapInfo.bootstrap,
        trackerReachable: bootstrapInfo.reachable,
        recent,
        drafts,
      };
      return state;
    }
    case "bf:trigger-capture": {
      const tab = await getActiveTab();
      return tab === undefined
        ? { ok: false, error: "No active tab" }
        : await openFeedbackOnTab(tab, message.mode, networkBuffer);
    }
    case "bf:delete-draft": {
      await deleteDraft(message.draftId);
      return { ok: true };
    }
    case "bf:retry-draft": {
      return await handleRetryDraft(message.draftId);
    }
    case "bf:save-settings": {
      const saved = await saveSettings(message.settings);
      const bootstrapInfo = await resolveBootstrap(true);
      return {
        ok: true,
        settings: saved,
        trackerReachable: bootstrapInfo.reachable,
        bootstrap: bootstrapInfo.bootstrap,
      };
    }
    case "bf:test-connection": {
      return await handleTestConnection(message.trackerUrl);
    }
  }
}

chrome.runtime.onInstalled.addListener(() => {
  registerContextMenus();
});

chrome.runtime.onStartup.addListener(() => {
  registerContextMenus();
});

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    networkBuffer.recordStart({
      requestId: details.requestId,
      tabId: details.tabId,
      url: details.url,
      method: details.method,
      type: details.type,
      timeStamp: details.timeStamp,
      ...(details.initiator === undefined
        ? {}
        : { initiator: details.initiator }),
    });
  },
  { urls: ["<all_urls>"] },
);

chrome.webRequest.onCompleted.addListener(
  (details) => {
    networkBuffer.recordComplete({
      requestId: details.requestId,
      tabId: details.tabId,
      url: details.url,
      method: details.method,
      type: details.type,
      statusCode: details.statusCode,
      statusLine: details.statusLine,
      timeStamp: details.timeStamp,
      ...(details.initiator === undefined
        ? {}
        : { initiator: details.initiator }),
    });
  },
  { urls: ["<all_urls>"] },
);

chrome.webRequest.onErrorOccurred.addListener(
  (details) => {
    networkBuffer.recordError({
      requestId: details.requestId,
      tabId: details.tabId,
      url: details.url,
      method: details.method,
      type: details.type,
      error: details.error,
      timeStamp: details.timeStamp,
      ...(details.initiator === undefined
        ? {}
        : { initiator: details.initiator }),
    });
  },
  { urls: ["<all_urls>"] },
);

chrome.tabs.onRemoved.addListener((tabId) => {
  networkBuffer.clearTab(tabId);
});

const pendingTasks = new Map<string, Promise<void>>();

function trackTask(fn: () => Promise<void>, context: string): void {
  const id = crypto.randomUUID();
  const task = (async () => {
    try {
      await fn();
    } catch (error: unknown) {
      console.warn(`[browser-feedback] ${context} failed:`, error);
    } finally {
      pendingTasks.delete(id);
    }
  })();
  pendingTasks.set(id, task);
}

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (tab === undefined) return;
  switch (info.menuItemId) {
    case MENU_TEXT: {
      trackTask(async () => {
        await openFeedbackOnTab(tab, "text", networkBuffer);
      }, "context-menu:text");
      break;
    }
    case MENU_SCREENSHOT_PAGE: {
      trackTask(async () => {
        await openFeedbackOnTab(tab, "screenshot-page", networkBuffer);
      }, "context-menu:page");
      break;
    }
    case MENU_SCREENSHOT_AREA: {
      trackTask(async () => {
        await openFeedbackOnTab(tab, "screenshot-area", networkBuffer);
      }, "context-menu:area");
      break;
    }
    default: {
      break;
    }
  }
});

chrome.commands.onCommand.addListener((command) => {
  if (command !== "open-feedback-area") return;
  trackTask(async () => {
    const tab = await getActiveTab();
    if (tab !== undefined) {
      await openFeedbackOnTab(tab, "screenshot-area", networkBuffer);
    }
  }, "command:open-feedback-area");
});

chrome.runtime.onMessage.addListener(
  (rawMessage: unknown, sender, sendResponse) => {
    const parsed = BackgroundRequestSchema.safeParse(rawMessage);
    if (!parsed.success) return false;
    trackTask(async () => {
      const result = await handleBackgroundRequest(parsed.data, sender);
      sendResponse(result);
    }, `message:${parsed.data.type}`);
    return true;
  },
);
