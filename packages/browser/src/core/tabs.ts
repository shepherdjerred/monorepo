import { randomUUID } from "node:crypto";
import type { Page, Request, Response } from "patchright-core";
import type {
  NavigateInput,
  OpenTabInput,
  ScopeName,
  TabInfo,
} from "#contract/schemas.ts";
import {
  assertAllowedNavigationUrl,
  type NavigationPolicy,
  sanitizeUrl,
} from "#security/policy.ts";
import { reportUrl } from "./report-redaction.ts";
import { scrubTabInfo } from "./secret-state.ts";
import {
  bestEffort,
  type ManagedSession,
  type ManagedTab,
  pushBounded,
} from "./types.ts";

const MAX_CONSOLE_PER_TAB = 200;
const MAX_ERRORS_PER_TAB = 100;
const MAX_NETWORK_PER_TAB = 500;

function recordFailedRequest(
  tab: ManagedTab,
  request: Request,
  status: number | null,
  error: string | null,
): void {
  pushBounded(
    tab.failedRequests,
    {
      timestamp: new Date().toISOString(),
      method: request.method(),
      url: reportUrl(request.url()),
      status,
      error,
    },
    MAX_ERRORS_PER_TAB,
  );
}

const webAuthnSuppressedPages = new WeakSet<Page>();

/**
 * Suppresses Chromium's native WebAuthn modal sheet on headless tabs.
 * Inside a macOS Aqua GUI session, sites that auto-trigger
 * `navigator.credentials.get({ mediation: "required" })` (e.g. Amazon Passkeys)
 * open an invisible native modal dialog over `--headless=new` that swallows
 * subsequent clicks indefinitely. Keeping the CDP session open with
 * `enableUI: false` suppresses the modal without injecting page JS.
 */
async function suppressHeadlessWebAuthnUi(
  session: ManagedSession,
  page: Page,
): Promise<void> {
  if (session.headed || webAuthnSuppressedPages.has(page)) return;
  webAuthnSuppressedPages.add(page);
  try {
    const cdp = await session.context.newCDPSession(page);
    await cdp.send("WebAuthn.enable", { enableUI: false });
  } catch {
    // Non-Chromium engines or already-closed pages can ignore CDP setup errors.
  }
}

export function createManagedTab(options: {
  readonly session: ManagedSession;
  readonly page: Page;
  readonly tabs: Map<string, ManagedTab>;
}): ManagedTab {
  void suppressHeadlessWebAuthnUi(options.session, options.page);
  const id = `tab_${randomUUID().slice(0, 12)}`;
  const now = Date.now();
  const tab: ManagedTab = {
    id,
    sessionId: options.session.id,
    profileName: options.session.profileName,
    page: options.page,
    activeFrame: null,
    lastSnapshotText: undefined,
    refLabels: new Map(),
    accessibility: null,
    consoleLog: [],
    pageErrors: [],
    networkLog: [],
    steps: [],
    failedRequests: [],
    createdAt: new Date(now).toISOString(),
    lastActiveAt: now,
  };
  options.tabs.set(id, tab);
  options.session.tabIds.add(id);

  options.page.on("console", (msg) => {
    const loc = msg.location();
    const locStr =
      loc.url.length > 0
        ? `${sanitizeUrl(loc.url)}:${String(loc.lineNumber)}`
        : undefined;
    pushBounded(
      tab.consoleLog,
      {
        level: msg.type(),
        text: msg.text().slice(0, 4000),
        ...(locStr === undefined ? {} : { location: locStr }),
        timestamp: new Date().toISOString(),
      },
      MAX_CONSOLE_PER_TAB,
    );
  });

  options.page.on("pageerror", (error) => {
    pushBounded(
      tab.pageErrors,
      {
        message: error.message.slice(0, 2000),
        ...(error.stack === undefined
          ? {}
          : { stack: error.stack.slice(0, 4000) }),
        timestamp: new Date().toISOString(),
      },
      MAX_ERRORS_PER_TAB,
    );
  });

  options.page.on("response", (response) => {
    if (options.session.secretState.secretLocked) return;
    const req = response.request();
    pushBounded(
      tab.networkLog,
      {
        url: req.url(),
        method: req.method(),
        status: response.status(),
        resourceType: req.resourceType(),
        requestHeaders: req.headers(),
        timestamp: new Date().toISOString(),
      },
      MAX_NETWORK_PER_TAB,
    );
    if (response.status() >= 400) {
      recordFailedRequest(tab, req, response.status(), null);
    }
  });

  options.page.on("requestfailed", (request) => {
    if (options.session.secretState.secretLocked) return;
    recordFailedRequest(
      tab,
      request,
      null,
      request.failure()?.errorText ?? null,
    );
  });

  options.page.on("close", () => {
    options.tabs.delete(tab.id);
    options.session.tabIds.delete(tab.id);
  });

  return tab;
}

/** The page's own answer, so a caller can see a rate limit or a refusal. */
async function describeResponse(
  response: Response | null,
): Promise<Pick<TabInfo, "httpStatus" | "retryAfter">> {
  if (response === null) return {};
  const retryAfter = await response.headerValue("retry-after");
  return {
    httpStatus: response.status(),
    ...(retryAfter === null ? {} : { retryAfter }),
  };
}

export async function formatTabInfo(
  tab: ManagedTab,
  session?: ManagedSession,
): Promise<TabInfo> {
  let title: string;
  try {
    title = await tab.page.title();
  } catch {
    title = "";
  }
  const info: TabInfo = {
    id: tab.id,
    sessionId: tab.sessionId,
    profileName: tab.profileName,
    url: sanitizeUrl(tab.page.url()),
    title,
    activeFrameUrl:
      tab.activeFrame === null ? null : sanitizeUrl(tab.activeFrame.url()),
    createdAt: tab.createdAt,
    lastActiveAt: new Date(tab.lastActiveAt).toISOString(),
  };
  return session === undefined ? info : scrubTabInfo(session, info);
}

export async function listManagedTabs(options: {
  readonly scope: ScopeName;
  readonly tabs: ReadonlyMap<string, ManagedTab>;
  readonly sessions: ReadonlyMap<string, ManagedSession>;
  readonly filter?:
    | {
        readonly sessionId?: string | undefined;
        readonly profileName?: string | undefined;
      }
    | undefined;
}): Promise<TabInfo[]> {
  const out: TabInfo[] = [];
  for (const tab of options.tabs.values()) {
    const session = options.sessions.get(tab.sessionId);
    if (session === undefined) continue;
    if (
      options.scope !== "local" &&
      options.scope !== "hub" &&
      session.scope !== options.scope
    ) {
      continue;
    }
    if (
      options.filter?.sessionId !== undefined &&
      tab.sessionId !== options.filter.sessionId
    ) {
      continue;
    }
    if (
      options.filter?.profileName !== undefined &&
      tab.profileName !== options.filter.profileName
    ) {
      continue;
    }
    out.push(await formatTabInfo(tab, session));
  }
  return out;
}

export async function openManagedTab(options: {
  readonly session: ManagedSession;
  readonly input: OpenTabInput;
  readonly navigationPolicy: NavigationPolicy;
  readonly tabs: Map<string, ManagedTab>;
  readonly onNavigationError: (tab: ManagedTab, error: unknown) => void;
  readonly closeOnFailure: (tabId: string) => Promise<void>;
}): Promise<TabInfo> {
  if (options.input.url !== undefined) {
    assertAllowedNavigationUrl(options.input.url, options.navigationPolicy);
  }
  const page = await options.session.context.newPage();
  await suppressHeadlessWebAuthnUi(options.session, page);
  const tab = createManagedTab({
    session: options.session,
    page,
    tabs: options.tabs,
  });
  if (options.input.initScript !== undefined) {
    options.session.secretState.initScriptTainted = true;
    await page.addInitScript(options.input.initScript);
  }
  let response: Response | null = null;
  if (options.input.url !== undefined) {
    try {
      response = await page.goto(options.input.url, {
        waitUntil: options.input.waitUntil,
        timeout: options.input.timeoutMs,
      });
    } catch (error) {
      options.onNavigationError(tab, error);
      await bestEffort(() => options.closeOnFailure(tab.id));
      throw error;
    }
  }
  return {
    ...(await formatTabInfo(tab, options.session)),
    ...(await describeResponse(response)),
  };
}

export async function navigateManagedTab(options: {
  readonly session: ManagedSession;
  readonly tab: ManagedTab;
  readonly input: NavigateInput;
  readonly navigationPolicy: NavigationPolicy;
  readonly onNavigationError: (url: string, detail: string) => void;
}): Promise<TabInfo> {
  assertAllowedNavigationUrl(options.input.url, options.navigationPolicy);
  options.tab.activeFrame = null;
  options.tab.lastSnapshotText = undefined;
  let response: Response | null;
  try {
    response = await options.tab.page.goto(options.input.url, {
      waitUntil: options.input.waitUntil,
      timeout: options.input.timeoutMs,
    });
  } catch (error) {
    options.onNavigationError(
      options.input.url,
      error instanceof Error ? error.message : String(error),
    );
    throw error;
  }
  return {
    ...(await formatTabInfo(options.tab, options.session)),
    ...(await describeResponse(response)),
  };
}

export async function closeManagedTab(options: {
  readonly scope: ScopeName;
  readonly tabId: string;
  readonly tabs: Map<string, ManagedTab>;
  readonly sessions: ReadonlyMap<string, ManagedSession>;
  readonly assertOwned: (scope: ScopeName, sessionId: string) => void;
  readonly keepLastHeadedPage: boolean;
}): Promise<{ closed: boolean; kept: boolean }> {
  const tab = options.tabs.get(options.tabId);
  if (tab === undefined) return { closed: false, kept: false };
  options.assertOwned(options.scope, tab.sessionId);
  const session = options.sessions.get(tab.sessionId);
  if (
    options.keepLastHeadedPage &&
    session?.headed === true &&
    session.context.pages().every((page) => page === tab.page)
  ) {
    return { closed: false, kept: true };
  }
  options.tabs.delete(options.tabId);
  session?.tabIds.delete(options.tabId);
  await bestEffort(() => tab.page.close());
  return { closed: true, kept: false };
}
