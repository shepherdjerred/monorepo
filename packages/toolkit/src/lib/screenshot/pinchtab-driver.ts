/**
 * Drives PinchTab to capture a screenshot of a booted dev server: create a
 * scoped agent session, record lease files under `~/.toolkit/tend/leases`,
 * navigate (through an auth flow first if the package needs one), wait for
 * readiness, screenshot, and always close opened tabs + remove leases in
 * `finally`.
 */
import http from "node:http";
import {
  closeTab,
  countSelector,
  createSession,
  currentUrl,
  navigateNewTab,
  navigateTab,
  revokeSession,
  screenshot as pinchtabScreenshot,
  setMedia,
  setViewport,
} from "#lib/pinchtab-cli/client.ts";
import { ensurePinchtabDaemon } from "#lib/pinchtab-cli/daemon.ts";
import {
  authUrlFor,
  type BaseCaptureOptions,
  stripTrailingSlash,
} from "./auth-flow.ts";
import { createPinchtabLease } from "./pinchtab-lease.ts";

const AGENT_ID = "toolkit-screenshot";

export type PinchtabDriverClient = {
  createSession: typeof createSession;
  revokeSession: typeof revokeSession;
  navigateNewTab: typeof navigateNewTab;
  navigateTab: typeof navigateTab;
  setViewport: typeof setViewport;
  setMedia: typeof setMedia;
  countSelector: typeof countSelector;
  currentUrl: typeof currentUrl;
  screenshot: typeof pinchtabScreenshot;
  closeTab: typeof closeTab;
};

const defaultClient: PinchtabDriverClient = {
  createSession,
  revokeSession,
  navigateNewTab,
  navigateTab,
  setViewport,
  setMedia,
  countSelector,
  currentUrl,
  screenshot: pinchtabScreenshot,
  closeTab,
};

export type CaptureOptions = BaseCaptureOptions & {
  /** Optional PinchTab client override for unit tests. */
  client?: PinchtabDriverClient | undefined;
  /** Optional daemon ensure override; runs automatically for the default client. */
  ensureDaemon?: (() => Promise<unknown>) | undefined;
};

function unwrap<T>(
  result: {
    success: boolean;
    data?: T | undefined;
    error?: string | undefined;
  },
  action: string,
): T {
  if (!result.success || result.data === undefined) {
    throw new Error(`${action} failed: ${result.error ?? "unknown error"}`);
  }
  return result.data;
}

/**
 * Start a short-lived loopback HTTP server serving an empty HTML document so
 * PinchTab 0.15.2+ (which rejects `about:blank` and `data:` URLs with HTTP 400)
 * can open a blank tab and apply viewport / `prefers-color-scheme` emulation
 * before the target page's first paint.
 */
async function withBlankHttpPage<T>(
  fn: (blankUrl: string) => Promise<T>,
): Promise<T> {
  const server = http.createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end("<!doctype html><title>blank</title>");
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      resolve();
    });
  });
  try {
    const addr = server.address();
    const port = addr !== null && typeof addr === "object" ? addr.port : 0;
    return await fn(`http://127.0.0.1:${String(port)}/`);
  } finally {
    await new Promise<void>((resolve) => {
      server.close(() => {
        resolve();
      });
    });
  }
}

async function openConfiguredTargetTab(
  sessionToken: string,
  targetUrl: string,
  options: CaptureOptions,
  client: PinchtabDriverClient,
): Promise<{
  tabId: string;
  tabLease: Awaited<ReturnType<typeof createPinchtabLease>>;
  cleanupTab: (strict: boolean) => Promise<void>;
}> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const needsPrePaintEmulation =
    options.viewport !== undefined || options.theme !== undefined;

  const tabId = needsPrePaintEmulation
    ? await withBlankHttpPage(async (blankUrl) =>
        unwrap(
          await client.navigateNewTab(sessionToken, blankUrl),
          "pinchtab nav",
        ),
      )
    : unwrap(
        await client.navigateNewTab(sessionToken, targetUrl),
        "pinchtab nav",
      );

  const tabLease = await createPinchtabLease(tabId, timeoutMs);

  let tabCleanedUp = false;
  const cleanupTab = async (strict: boolean): Promise<void> => {
    if (tabCleanedUp) {
      return;
    }
    tabCleanedUp = true;
    try {
      const closed = await client.closeTab(sessionToken, tabId);
      if (strict) {
        unwrap(closed, "pinchtab tab close");
      }
    } finally {
      await tabLease.release();
    }
  };

  options.registerCleanup?.(async () => {
    await cleanupTab(false);
  });

  if (needsPrePaintEmulation) {
    try {
      if (options.viewport) {
        unwrap(
          await client.setViewport(
            sessionToken,
            tabId,
            options.viewport.width,
            options.viewport.height,
          ),
          "pinchtab set viewport",
        );
      }
      if (options.theme) {
        unwrap(
          await client.setMedia(
            sessionToken,
            tabId,
            "prefers-color-scheme",
            options.theme,
          ),
          "pinchtab set media",
        );
      }
      unwrap(
        await client.navigateTab(sessionToken, tabId, targetUrl),
        "pinchtab nav",
      );
    } catch (error) {
      await cleanupTab(false);
      throw error;
    }
  }

  return { tabId, tabLease, cleanupTab };
}

/**
 * Everything between session-create and session-revoke: open a tab, track its
 * lease, configure viewport/media emulation *before* loading the target page,
 * wait for readiness, screenshot, and always close the tab + lease in `finally`.
 */
async function runCapture(
  session: { sessionToken: string },
  options: CaptureOptions,
  client: PinchtabDriverClient,
): Promise<{ path: string }> {
  const timeoutMs = options.timeoutMs ?? 60_000;
  const targetUrl =
    options.authFlow === undefined
      ? `${options.baseUrl}${options.route}`
      : `${options.baseUrl}${authUrlFor(options.authFlow.flow, options.route, options.authFlow.discordId)}`;

  const { tabId, cleanupTab } = await openConfiguredTargetTab(
    session.sessionToken,
    targetUrl,
    options,
    client,
  );

  let succeeded = false;
  try {
    if (options.waitForSelector === undefined) {
      await new Promise((resolve) => {
        setTimeout(resolve, 1000);
      });
    } else {
      const selector = options.waitForSelector;
      const deadline = Date.now() + timeoutMs;
      let found = false;
      while (Date.now() < deadline) {
        const count = unwrap(
          await client.countSelector(session.sessionToken, tabId, selector),
          "pinchtab count",
        );
        if (count.count > 0) {
          found = true;
          break;
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 300);
        });
      }
      if (!found) {
        throw new Error(
          `selector "${selector}" never appeared within ${String(timeoutMs)}ms`,
        );
      }
    }

    if (options.authFlow !== undefined) {
      const landedUrl = unwrap(
        await client.currentUrl(session.sessionToken, tabId),
        "pinchtab url",
      );
      const landedPath = new URL(landedUrl).pathname;
      if (
        stripTrailingSlash(landedPath) !== stripTrailingSlash(options.route)
      ) {
        throw new Error(
          `${options.authFlow.flow}: expected to land on "${options.route}" but the tab is at "${landedUrl}" — the route may not exist (the app redirected it) or the login redirect failed.`,
        );
      }
    }

    unwrap(
      await client.screenshot(session.sessionToken, tabId, options.outPath, {
        fullPage: options.fullPage,
      }),
      "pinchtab screenshot",
    );

    succeeded = true;
    return { path: options.outPath };
  } finally {
    await cleanupTab(succeeded);
  }
}

export async function captureScreenshot(
  options: CaptureOptions,
): Promise<{ path: string }> {
  const client = options.client ?? defaultClient;
  if (options.ensureDaemon !== undefined) {
    await options.ensureDaemon();
  } else if (options.client === undefined) {
    await ensurePinchtabDaemon();
  }
  const session = unwrap(
    await client.createSession(AGENT_ID, `toolkit screenshot ${options.route}`),
    "pinchtab session create",
  );
  const sessionLease = await createPinchtabLease(session.id, options.timeoutMs);

  let sessionCleanedUp = false;
  const cleanupSession = async (strict: boolean): Promise<void> => {
    if (sessionCleanedUp) {
      return;
    }
    sessionCleanedUp = true;
    try {
      const revoked = await client.revokeSession(session.id);
      if (strict) {
        unwrap(revoked, "pinchtab session revoke");
      }
    } finally {
      await sessionLease.release();
    }
  };

  options.registerCleanup?.(async () => {
    await cleanupSession(false);
  });

  let succeeded = false;
  try {
    const capture = await runCapture(session, options, client);
    succeeded = true;
    return capture;
  } finally {
    await cleanupSession(succeeded);
  }
}
