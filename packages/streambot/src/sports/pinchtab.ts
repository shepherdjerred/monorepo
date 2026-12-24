import { z } from "zod";
import { readBrowserJsonResponse } from "./browser-json.ts";
import { logger } from "@shepherdjerred/streambot/util/logger.ts";
import { readSportsMediaPage } from "./media-page.ts";
import {
  openSportsBrowserTab,
  sportsTabPrefix,
  startFirstPartySportsProfile,
  startPinchtabSportsInstance,
  type SportsBrowserProtocol,
} from "./browser/protocol.ts";
import {
  approvedCapturedHlsUrl,
  approvedPlayerFrameUrl,
  approvedRuntimePlayerUrl,
  capturedHeaders,
  playerControlRef,
  playerFrameRef,
  playerHlsUrl,
} from "@shepherdjerred/streambot/sports/pinchtab-player.ts";

const log = logger.child("sports-browser");
const PROFILE_NAME = "streambot";
/** The first-party filter drops images, and one play control is a bare SVG. */
const SNAPSHOT_SUFFIX: Readonly<Record<SportsBrowserProtocol, string>> = {
  "first-party": "/snapshot",
  pinchtab: "/snapshot?interactive=true",
};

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

class PinchtabHttpError extends Error {
  constructor(readonly status: number) {
    super(`Sports browser request failed (${String(status)})`);
  }
}

export type SportsPageRenderer = {
  readonly mediaPage?: (
    url: string,
    signal: AbortSignal,
  ) => Promise<{
    readonly html: string;
    readonly headers: Readonly<Record<string, string>>;
  }>;
  readonly html: (url: string, signal: AbortSignal) => Promise<string>;
  readonly runtimeStreams: (
    url: string,
    signal: AbortSignal,
  ) => Promise<{
    readonly resources: readonly string[];
    readonly headers: Readonly<Record<string, string>>;
  }>;
};

export type PinchtabConfig = {
  readonly baseUrl: string;
  readonly token: string | undefined;
  /** A separate profile can be selected for isolated local acceptance tests. */
  readonly profileName?: string;
  readonly protocol?: SportsBrowserProtocol;
};

export class PinchtabSportsBrowser implements SportsPageRenderer {
  private instanceId: string | null = null;
  private pendingInstance: Promise<string> | null = null;
  private readonly protocol: SportsBrowserProtocol;

  constructor(private readonly config: PinchtabConfig) {
    this.protocol = config.protocol ?? "pinchtab";
  }

  private tabPath(tabId: string, suffix: string): string {
    return `${sportsTabPrefix(this.protocol)}/${encodeURIComponent(tabId)}${suffix}`;
  }

  /** Free media bootstrap tickets are bound to the browser's actual User-Agent. */
  async mediaPage(
    url: string,
    signal: AbortSignal,
  ): Promise<{
    html: string;
    headers: Readonly<Record<string, string>>;
  }> {
    return await readSportsMediaPage(url, signal, {
      open: this.openTab.bind(this),
      json: this.json.bind(this),
      close: this.closeTab.bind(this),
      tabPrefix: sportsTabPrefix(this.protocol),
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
  ): Promise<{
    readonly resources: readonly string[];
    readonly headers: Readonly<Record<string, string>>;
  }> {
    const requestedPage = new URL(url);
    if (!approvedRuntimePlayerUrl(requestedPage)) {
      throw new Error("Sports player page is not an approved HTTPS source");
    }
    const { tabId } = await this.openTab(url, signal);
    try {
      const waitBody =
        this.protocol === "first-party"
          ? { loadState: "domcontentloaded", timeoutMs: 10_000 }
          : { load: "content-loaded", timeout: 10_000 };
      await this.json(this.tabPath(tabId, "/wait"), signal, {
        method: "POST",
        body: JSON.stringify(waitBody),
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
          await this.json(
            this.tabPath(tabId, SNAPSHOT_SUFFIX[this.protocol]),
            signal,
          ),
        );
        const frameRef =
          requestedPage.hostname === "streame.center"
            ? playerFrameRef(snapshot.nodes)
            : undefined;
        if (frameRef !== undefined) {
          const frameStream = await this.streamFromPlayerFrame(
            tabId,
            frameRef,
            requestedPage.toString(),
            signal,
          );
          if (frameStream !== null) return frameStream;
        }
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
  ): Promise<{
    readonly resources: readonly string[];
    readonly headers: Readonly<Record<string, string>>;
  } | null> {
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
    if (this.config.token === undefined) {
      throw new Error("Sports browser credentials are not configured");
    }
    const instanceId = await this.ensureInstance(signal);
    try {
      return await this.openTabOnInstance(instanceId, url, signal);
    } catch (error) {
      if (
        !(error instanceof PinchtabHttpError) ||
        (error.status !== 404 && error.status !== 410)
      ) {
        throw error;
      }
      // PinchTab may restart independently of Streambot. A missing instance
      // invalidates only this cached browser identity, then gets one retry.
      if (this.instanceId === instanceId) this.instanceId = null;
      return await this.openTabOnInstance(
        await this.ensureInstance(signal),
        url,
        signal,
      );
    }
  }

  private async openTabOnInstance(
    instanceId: string,
    url: string,
    signal: AbortSignal,
  ): Promise<{ tabId: string }> {
    return await openSportsBrowserTab({
      protocol: this.protocol,
      instanceId,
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

  private async ensureInstance(signal: AbortSignal): Promise<string> {
    signal.throwIfAborted();
    if (this.instanceId !== null) return this.instanceId;
    const pending = (this.pendingInstance ??= this.startInstanceAndClear());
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

  private async startInstanceAndClear(): Promise<string> {
    try {
      const timeout = AbortSignal.timeout(30_000);
      const profileName = this.config.profileName ?? PROFILE_NAME;
      const id =
        this.protocol === "first-party"
          ? await startFirstPartySportsProfile(
              profileName,
              this.json.bind(this),
              timeout,
            )
          : await startPinchtabSportsInstance(
              profileName,
              this.json.bind(this),
              timeout,
            );
      this.instanceId = id;
      return id;
    } finally {
      this.pendingInstance = null;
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
      `${this.config.baseUrl.replace(/\/$/, "")}${path}`,
      { ...options, headers, signal },
    );
    if (!response.ok) {
      log.warn("PinchTab request failed", {
        method: options.method ?? "GET",
        status: response.status,
      });
      throw new PinchtabHttpError(response.status);
    }
    return response;
  }
}
