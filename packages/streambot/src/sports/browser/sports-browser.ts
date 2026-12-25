import { z } from "zod";
import { readBrowserJsonResponse } from "./json.ts";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";
import { readSportsMediaPage } from "@shepherdjerred/streambot/sports/media-page.ts";
import {
  openSportsBrowserTab,
  SPORTS_TAB_PREFIX,
  startSportsProfile,
} from "./session.ts";
import {
  approvedCapturedHlsUrl,
  approvedPlayerFrameUrl,
  approvedRuntimePlayerUrl,
  capturedHeaders,
  playerControlRef,
  playerFrameRef,
  playerHlsUrl,
} from "./player.ts";

const log = logger.child("sports-browser");
const PROFILE_NAME = "streambot";
/** Unfiltered: the interactive filter drops images, and one play control is a bare SVG. */
const SNAPSHOT_SUFFIX = "/snapshot";

const PageSchema = z.looseObject({
  html: z.string(),
  url: z.string().optional(),
});
const NetworkEntrySchema = z.looseObject({
  url: z.url(),
  status: z.number().int().optional(),
  requestHeaders: z.record(z.string(), z.string()).optional(),
});
const NetworkCaptureSchema = z.looseObject({
  entries: z.array(NetworkEntrySchema),
});
const SnapshotSchema = z.looseObject({
  nodes: z.array(
    z.looseObject({
      ref: z.string(),
      tag: z.string().optional(),
      role: z.string().optional(),
      name: z.string().optional(),
      frameUrl: z.string().optional(),
      childFrameUrl: z.string().optional(),
    }),
  ),
});
const FrameSchema = z.looseObject({
  frame: z.looseObject({ frameUrl: z.url() }),
});
const ClickSchema = z.looseObject({
  success: z.boolean(),
  result: z.looseObject({ clicked: z.boolean() }),
});

class SportsBrowserHttpError extends Error {
  constructor(readonly status: number) {
    super(`Sports browser request failed (${String(status)})`);
  }
}

type MediaPage = {
  readonly html: string;
  readonly headers: Readonly<Record<string, string>>;
};

type RuntimeStreams = {
  readonly resources: readonly string[];
  readonly headers: Readonly<Record<string, string>>;
};

export type SportsPageRenderer = {
  readonly mediaPage?: (url: string, signal: AbortSignal) => Promise<MediaPage>;
  readonly html: (url: string, signal: AbortSignal) => Promise<string>;
  readonly runtimeStreams: (
    url: string,
    signal: AbortSignal,
  ) => Promise<RuntimeStreams>;
};

export type SportsBrowserConfig = {
  readonly baseUrl?: string | undefined;
  readonly token?: string | undefined;
  /** A separate profile can be selected for isolated local acceptance tests. */
  readonly profileName?: string;
};

export class SportsBrowser implements SportsPageRenderer {
  private sessionId: string | null = null;
  private pendingSession: Promise<string> | null = null;

  constructor(private readonly config: SportsBrowserConfig) {}

  private tabPath(tabId: string, suffix: string): string {
    return `${SPORTS_TAB_PREFIX}/${encodeURIComponent(tabId)}${suffix}`;
  }

  /** Free media bootstrap tickets are bound to the browser's actual User-Agent. */
  async mediaPage(url: string, signal: AbortSignal): Promise<MediaPage> {
    return await readSportsMediaPage(url, signal, {
      open: this.openTab.bind(this),
      json: this.json.bind(this),
      close: this.closeTab.bind(this),
    });
  }

  async html(url: string, signal: AbortSignal): Promise<string> {
    const { tabId } = await this.openTab(url, signal);
    try {
      const deadline = Date.now() + 20_000;
      for (;;) {
        signal.throwIfAborted();
        const page = PageSchema.parse(
          await this.json(this.tabPath(tabId, "/html"), signal),
        );
        if (
          new URL(url).hostname !== "tvsportslive.fr" ||
          !/<title[^>]*>\s*Just a moment/i.test(page.html)
        ) {
          return page.html;
        }
        if (Date.now() >= deadline) {
          throw new Error("TvSportsLive browser verification did not complete");
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 500);
        });
      }
    } finally {
      await this.closeTab(tabId);
    }
  }

  async runtimeStreams(
    url: string,
    signal: AbortSignal,
  ): Promise<RuntimeStreams> {
    const requestedPage = new URL(url);
    if (!approvedRuntimePlayerUrl(requestedPage)) {
      throw new Error("Sports player page is not an approved HTTPS source");
    }
    const { tabId } = await this.openTab(url, signal);
    try {
      await this.json(this.tabPath(tabId, "/wait"), signal, {
        method: "POST",
        body: JSON.stringify({
          loadState: "domcontentloaded",
          timeoutMs: 10_000,
        }),
      });
      const deadline = Date.now() + 20_000;
      let clickedPlay = false;
      while (Date.now() < deadline) {
        signal.throwIfAborted();
        const streams = await this.captureStreams(tabId, signal);
        const selected = streams.find((entry) =>
          approvedCapturedHlsUrl(entry.url, requestedPage),
        );
        if (selected !== undefined) {
          return {
            resources: [selected.url],
            headers: capturedHeaders(selected, requestedPage.toString()),
          };
        }
        const snapshot = SnapshotSchema.parse(
          await this.json(this.tabPath(tabId, SNAPSHOT_SUFFIX), signal),
        );
        const frameRef =
          requestedPage.hostname === "streame.center"
            ? playerFrameRef(snapshot.nodes)
            : undefined;
        const frameStream =
          frameRef === undefined
            ? null
            : await this.streamFromPlayerFrame(
                tabId,
                frameRef,
                requestedPage.toString(),
                signal,
              );
        if (frameStream !== null) return frameStream;
        if (!clickedPlay) {
          clickedPlay = await this.clickPlayerIfReady(
            tabId,
            snapshot,
            requestedPage,
            signal,
          );
        }
        await new Promise((resolve) => {
          setTimeout(resolve, 250);
        });
      }
      return { resources: [], headers: {} };
    } finally {
      await this.closeTab(tabId);
    }
  }

  private async captureStreams(
    tabId: string,
    signal: AbortSignal,
  ): Promise<z.infer<typeof NetworkEntrySchema>[]> {
    const capture = NetworkCaptureSchema.parse(
      await this.json(
        this.tabPath(tabId, "/network?filter=m3u8&limit=100"),
        signal,
      ),
    );
    return capture.entries.filter(
      (entry) => entry.status === 200 && /\.m3u8(?:\?|$)/i.test(entry.url),
    );
  }

  private async clickPlayerIfReady(
    tabId: string,
    snapshot: z.infer<typeof SnapshotSchema>,
    requestedPage: URL,
    signal: AbortSignal,
  ): Promise<boolean> {
    const playControlRef = playerControlRef(snapshot.nodes, requestedPage);
    if (playControlRef === undefined) return false;
    const click = ClickSchema.parse(
      await this.json(this.tabPath(tabId, "/action"), signal, {
        method: "POST",
        body: JSON.stringify({ kind: "click", ref: playControlRef }),
      }),
    );
    if (!click.success || !click.result.clicked) {
      throw new Error("Sports player play control was not clicked");
    }
    return true;
  }

  private async streamFromPlayerFrame(
    tabId: string,
    frameRef: string,
    playerUrl: string,
    signal: AbortSignal,
  ): Promise<RuntimeStreams | null> {
    const frame = FrameSchema.parse(
      await this.json(this.tabPath(tabId, "/frame"), signal, {
        method: "POST",
        body: JSON.stringify({ target: frameRef }),
      }),
    );
    try {
      if (!approvedPlayerFrameUrl(frame.frame.frameUrl)) return null;
      const page = PageSchema.parse(
        await this.json(this.tabPath(tabId, "/html"), signal),
      );
      const url = playerHlsUrl(page.html);
      if (url === null) return null;
      const capture = NetworkCaptureSchema.parse(
        await this.json(
          this.tabPath(tabId, "/network?filter=hls.php&limit=100"),
          signal,
        ),
      );
      const request = capture.entries.find(
        (entry) => entry.url === frame.frame.frameUrl,
      );
      return {
        resources: [url],
        headers:
          request === undefined
            ? { Referer: playerUrl }
            : capturedHeaders(request, playerUrl),
      };
    } finally {
      await this.json(this.tabPath(tabId, "/frame"), signal, {
        method: "POST",
        body: JSON.stringify({ target: "main" }),
      });
    }
  }

  private async openTab(
    url: string,
    signal: AbortSignal,
  ): Promise<{ tabId: string }> {
    if (this.config.baseUrl === undefined || this.config.token === undefined) {
      throw new Error("Sports browser is not configured");
    }
    const sessionId = await this.ensureSession(signal);
    try {
      return await this.openTabInSession(sessionId, url, signal);
    } catch (error) {
      if (
        !(error instanceof SportsBrowserHttpError) ||
        (error.status !== 404 && error.status !== 410)
      ) {
        throw error;
      }
      // The browser service may restart independently of Streambot. A missing session
      // invalidates only this cached browser identity, then gets one retry.
      if (this.sessionId === sessionId) this.sessionId = null;
      return await this.openTabInSession(
        await this.ensureSession(signal),
        url,
        signal,
      );
    }
  }

  private async openTabInSession(
    sessionId: string,
    url: string,
    signal: AbortSignal,
  ): Promise<{ tabId: string }> {
    return await openSportsBrowserTab({
      sessionId,
      url,
      json: this.json.bind(this),
      signal,
    });
  }

  private async closeTab(tabId: string): Promise<void> {
    try {
      await this.request(
        this.tabPath(tabId, "/close"),
        AbortSignal.timeout(5000),
        { method: "POST" },
      );
    } catch (error) {
      log.warn("Sports browser tab close failed", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  private async ensureSession(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    if (this.sessionId !== null) return this.sessionId;
    const pending = (this.pendingSession ??= this.startSessionAndClear());
    const aborted = Promise.withResolvers<never>();
    const onAbort = () => {
      aborted.reject(
        signal.reason instanceof Error
          ? signal.reason
          : new Error("Sports browser request was cancelled"),
      );
    };
    signal.addEventListener("abort", onAbort, { once: true });
    try {
      return await Promise.race([pending, aborted.promise]);
    } finally {
      signal.removeEventListener("abort", onAbort);
    }
  }

  private async startSessionAndClear(): Promise<string> {
    try {
      const timeout = AbortSignal.timeout(30_000);
      const profileName = this.config.profileName ?? PROFILE_NAME;
      const id = await startSportsProfile(
        profileName,
        this.json.bind(this),
        timeout,
      );
      this.sessionId = id;
      return id;
    } finally {
      this.pendingSession = null;
    }
  }

  private async json(
    path: string,
    signal: AbortSignal,
    options: RequestInit = {},
  ): Promise<unknown> {
    const response = await this.request(path, signal, options);
    return await readBrowserJsonResponse(response);
  }

  private async request(
    path: string,
    signal: AbortSignal,
    options: RequestInit = {},
  ): Promise<Response> {
    const headers = new Headers(options.headers);
    headers.set("authorization", `Bearer ${this.config.token ?? ""}`);
    if (options.body !== undefined)
      headers.set("content-type", "application/json");
    const response = await fetch(
      `${(this.config.baseUrl ?? "").replace(/\/$/, "")}${path}`,
      { ...options, headers, signal },
    );
    if (!response.ok) {
      log.warn("Sports browser request failed", {
        method: options.method ?? "GET",
        status: response.status,
      });
      throw new SportsBrowserHttpError(response.status);
    }
    return response;
  }
}
