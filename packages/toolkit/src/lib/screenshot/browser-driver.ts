/**
 * Drives the first-party `@shepherdjerred/browser` daemon to capture a
 * screenshot of a booted dev server. Viewport and `prefers-color-scheme` are
 * configured directly on the isolated BrowserContext before navigation — no
 * blank-page loopback workaround needed.
 */
import { mkdir } from "node:fs/promises";
import nodePath from "node:path";
import { getBrowserClient } from "#lib/browser/spawn.ts";
import {
  authUrlFor,
  type BaseCaptureOptions,
  stripTrailingSlash,
} from "./auth-flow.ts";
import { createBrowserLease } from "./browser-lease.ts";

const AGENT_ID = "toolkit-screenshot";

export type BrowserDriverClient = {
  createSession: (input: {
    readonly agentId: string;
    readonly viewport?: { width: number; height: number } | undefined;
    readonly colorScheme?: "light" | "dark" | undefined;
  }) => Promise<{ readonly id: string }>;
  revokeSession: (sessionId: string) => Promise<boolean>;
  openTab: (input: {
    readonly sessionId: string;
    readonly url: string;
    readonly timeoutMs: number;
  }) => Promise<{ readonly id: string; readonly url: string }>;
  waitForSelector: (
    tabId: string,
    selector: string,
    timeoutMs: number,
  ) => Promise<void>;
  currentUrl: (tabId: string) => Promise<string>;
  screenshot: (input: {
    readonly tabId: string;
    readonly fullPage: boolean;
    readonly timeoutMs: number;
  }) => Promise<Buffer>;
  closeTab: (tabId: string) => Promise<boolean>;
};

async function createDefaultBrowserDriverClient(): Promise<BrowserDriverClient> {
  const trpc = await getBrowserClient();
  return {
    createSession: async (input) => {
      const session = await trpc.sessions.create.mutate({
        agentId: input.agentId,
        engine: "chromium",
        extensions: false,
        headed: false,
        humanize: false,
        viewport: input.viewport,
        colorScheme: input.colorScheme,
        recordVideo: false,
      });
      return { id: session.id };
    },
    revokeSession: (sessionId) => trpc.sessions.revoke.mutate({ sessionId }),
    openTab: async (input) => {
      const tab = await trpc.tabs.open.mutate({
        sessionId: input.sessionId,
        url: input.url,
        waitUntil: "domcontentloaded",
        timeoutMs: input.timeoutMs,
      });
      return { id: tab.id, url: tab.url };
    },
    waitForSelector: async (tabId, selector, timeoutMs) => {
      await trpc.tabs.wait.mutate({ tabId, selector, timeoutMs });
    },
    currentUrl: async (tabId) => {
      const res = await trpc.tabs.url.query({ tabId });
      return res.url;
    },
    screenshot: async (input) => {
      const shot = await trpc.tabs.screenshot.mutate({
        tabId: input.tabId,
        fullPage: input.fullPage,
        format: "png",
        timeoutMs: input.timeoutMs,
      });
      return Buffer.from(shot.dataBase64, "base64");
    },
    closeTab: (tabId) => trpc.tabs.close.mutate({ tabId }),
  };
}

export type CaptureOptions = BaseCaptureOptions & {
  client?: BrowserDriverClient | undefined;
};

async function runTabCapture(
  sessionId: string,
  options: CaptureOptions,
  client: BrowserDriverClient,
): Promise<{ path: string }> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const targetUrl =
    options.authFlow === undefined
      ? `${options.baseUrl}${options.route}`
      : `${options.baseUrl}${authUrlFor(options.authFlow.flow, options.route, options.authFlow.discordId)}`;

  const tab = await client.openTab({ sessionId, url: targetUrl, timeoutMs });
  const tabLease = await createBrowserLease(tab.id, timeoutMs);

  let tabCleanedUp = false;
  const cleanupTab = async (): Promise<void> => {
    if (tabCleanedUp) return;
    tabCleanedUp = true;
    try {
      await client.closeTab(tab.id);
    } finally {
      await tabLease.release();
    }
  };
  options.registerCleanup?.(cleanupTab);

  try {
    await (options.waitForSelector === undefined
      ? new Promise((resolve) => {
          setTimeout(resolve, 1000);
        })
      : client.waitForSelector(tab.id, options.waitForSelector, timeoutMs));

    if (options.authFlow !== undefined) {
      const landedUrl = await client.currentUrl(tab.id);
      const landedPath = new URL(landedUrl).pathname;
      if (
        stripTrailingSlash(landedPath) !== stripTrailingSlash(options.route)
      ) {
        throw new Error(
          `${options.authFlow.flow}: expected to land on "${options.route}" but the tab is at "${landedUrl}" — the route may not exist (the app redirected it) or the login redirect failed.`,
        );
      }
    }

    const bytes = await client.screenshot({
      tabId: tab.id,
      fullPage: options.fullPage ?? false,
      timeoutMs,
    });
    await mkdir(nodePath.dirname(nodePath.resolve(options.outPath)), {
      recursive: true,
    });
    await Bun.write(options.outPath, bytes);
    return { path: options.outPath };
  } finally {
    await cleanupTab();
  }
}

export async function captureScreenshot(
  options: CaptureOptions,
): Promise<{ path: string }> {
  const client = options.client ?? (await createDefaultBrowserDriverClient());
  const session = await client.createSession({
    agentId: AGENT_ID,
    viewport: options.viewport,
    colorScheme: options.theme,
  });
  const sessionLease = await createBrowserLease(session.id, options.timeoutMs);

  let sessionCleanedUp = false;
  const cleanupSession = async (): Promise<void> => {
    if (sessionCleanedUp) return;
    sessionCleanedUp = true;
    try {
      await client.revokeSession(session.id);
    } finally {
      await sessionLease.release();
    }
  };
  options.registerCleanup?.(cleanupSession);

  try {
    return await runTabCapture(session.id, options, client);
  } finally {
    await cleanupSession();
  }
}
