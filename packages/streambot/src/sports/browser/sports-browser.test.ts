import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { SportsBrowser } from "@shepherdjerred/streambot/sports/browser/sports-browser.ts";

function sessionResponse(url: string, tabId: string): Response | null {
  if (url.endsWith("/v1/profiles/streambot/start")) {
    return Response.json({ id: "sess-streambot" });
  }
  return url.endsWith("/v1/tabs/open") ? Response.json({ id: tabId }) : null;
}

function testBrowser(): SportsBrowser {
  return new SportsBrowser({
    baseUrl: "http://browser.test",
    token: "test-token",
  });
}

async function testRuntimeStreams() {
  return await testBrowser().runtimeStreams(
    "https://streame.center/stream-east/ch49.php",
    new AbortController().signal,
  );
}

afterEach(() => vi.unstubAllGlobals());

describe("SportsBrowser streams", () => {
  it("discovers browser network requests without evaluation and closes the tab", async () => {
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    let captures = 0;
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const url =
          input instanceof Request
            ? input.url
            : input instanceof URL
              ? input.toString()
              : input;
        requests.push({ url, init });
        const session = sessionResponse(url, "tab-stream");
        if (session !== null) return session;
        if (url.endsWith("/snapshot")) {
          return Response.json({
            nodes: [
              {
                ref: "e1",
                tag: "svg",
                frameUrl:
                  "https://streame.center/stream-east/hls.php?stream=test",
              },
            ],
          });
        }
        if (url.endsWith("/action")) {
          return Response.json({ success: true, result: { clicked: true } });
        }
        if (url.includes("/network?filter=m3u8")) {
          captures += 1;
          return Response.json({
            count: captures === 1 ? 2 : 3,
            entries:
              captures === 1
                ? [
                    {
                      url: "https://edgestream12.pro/expired.m3u8",
                      status: 404,
                    },
                    {
                      url: "https://ads.example.com/ad.m3u8",
                      status: 200,
                      requestHeaders: { Referer: "https://ads.example.com/" },
                    },
                  ]
                : [
                    {
                      url: "https://edgestream12.pro/expired.m3u8",
                      status: 404,
                    },
                    {
                      url: "https://ads.example.com/ad.m3u8",
                      status: 200,
                      requestHeaders: { Referer: "https://ads.example.com/" },
                    },
                    {
                      url: "https://edgestream12.pro/live.m3u8?token=secret",
                      status: 200,
                      requestHeaders: {
                        "User-Agent": "Chrome test user agent",
                        Origin: "https://streame.center",
                        Referer: "https://streame.center/stream-east/ch49.php",
                        Cookie: "do-not-forward-this-cookie",
                      },
                    },
                  ],
          });
        }
        return Response.json({ status: "ok" });
      },
    );

    const result = await testRuntimeStreams();

    expect(result).toEqual({
      resources: ["https://edgestream12.pro/live.m3u8?token=secret"],
      headers: {
        "User-Agent": "Chrome test user agent",
        Origin: "https://streame.center",
        Referer: "https://streame.center/stream-east/ch49.php",
      },
    });
    expect(captures).toBe(2);
    expect(requests.some(({ url }) => url.endsWith("/evaluate"))).toBe(false);
    expect(
      requests.find(({ url }) => url.endsWith("/action"))?.init?.body,
    ).toBe(JSON.stringify({ kind: "click", ref: "e1" }));
    expect(
      requests.some(({ url }) => url.endsWith("/v1/tabs/tab-stream/close")),
    ).toBe(true);
  });

  it("reads a signed HLS URL from the rendered nested player frame", async () => {
    const requests: string[] = [];
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        requests.push(url);
        const session = sessionResponse(url, "tab-frame");
        if (session !== null) return session;
        if (url.includes("/network?filter=m3u8")) {
          return Response.json({ entries: [] });
        }
        if (url.endsWith("/snapshot")) {
          return Response.json({
            nodes: [
              {
                ref: "e0",
                tag: "iframe",
                childFrameUrl:
                  "https://streame.center/stream-east/hls.php?stream=channel",
              },
            ],
          });
        }
        if (
          url.endsWith("/frame") &&
          init?.body === JSON.stringify({ target: "e0" })
        ) {
          return Response.json({
            frame: {
              frameUrl:
                "https://streame.center/stream-east/hls.php?stream=channel",
            },
          });
        }
        if (url.endsWith("/html")) {
          return Response.json({
            html: `<script>var streamUrl = "https://edgestream12.pro/live.m3u8?token=secret";</script>`,
          });
        }
        if (url.includes("/network?filter=hls.php")) {
          return Response.json({
            entries: [
              {
                url: "https://streame.center/stream-east/hls.php?stream=channel",
                status: 200,
                requestHeaders: {
                  "User-Agent": "Chrome test user agent",
                  Referer: "https://streame.center/stream-east/ch49.php",
                },
              },
            ],
          });
        }
        return Response.json({ status: "ok" });
      },
    );

    const result = await testRuntimeStreams();

    expect(result).toEqual({
      resources: ["https://edgestream12.pro/live.m3u8?token=secret"],
      headers: {
        "User-Agent": "Chrome test user agent",
        Referer: "https://streame.center/stream-east/ch49.php",
      },
    });
    expect(requests.some((url) => url.endsWith("/action"))).toBe(false);
    expect(
      requests.some((url) => url.endsWith("/v1/tabs/tab-frame/close")),
    ).toBe(true);
  });
});

describe("SportsBrowser TvSportsLive player", () => {
  it("plays a TvSportsLive embed and captures its browser HLS request", async () => {
    const requests: { url: string; init: RequestInit | undefined }[] = [];
    let captures = 0;
    vi.stubGlobal(
      "fetch",
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = input instanceof Request ? input.url : String(input);
        requests.push({ url, init });
        const session = sessionResponse(url, "tab-tv");
        if (session !== null) return session;
        if (url.includes("/network?filter=m3u8")) {
          captures += 1;
          return Response.json({
            entries:
              captures === 1
                ? []
                : [
                    {
                      url: "https://lb16.strmd.st/secure/live/mono.m3u8",
                      status: 200,
                      requestHeaders: {
                        Referer: "https://embed.st/",
                        "User-Agent": "Chrome test user agent",
                      },
                    },
                  ],
          });
        }
        if (url.endsWith("/snapshot")) {
          return Response.json({
            nodes: [
              {
                ref: "e1",
                role: "button",
                name: "Play",
                tag: "div",
                frameUrl:
                  "https://embed.st/embed/admin/ppv-baltimore-ravens-at-dallas-cowboys/1",
              },
            ],
          });
        }
        return url.endsWith("/action")
          ? Response.json({ success: true, result: { clicked: true } })
          : Response.json({ status: "ok" });
      },
    );

    const result = await testBrowser().runtimeStreams(
      "https://embed.st/embed/admin/ppv-baltimore-ravens-at-dallas-cowboys/1",
      new AbortController().signal,
    );

    expect(result).toEqual({
      resources: ["https://lb16.strmd.st/secure/live/mono.m3u8"],
      headers: {
        Referer: "https://embed.st/",
        "User-Agent": "Chrome test user agent",
      },
    });
    expect(
      requests.find(({ url }) => url.endsWith("/action"))?.init?.body,
    ).toBe(JSON.stringify({ kind: "click", ref: "e1" }));
    expect(
      requests.some(({ url }) => url.endsWith("/v1/tabs/tab-tv/close")),
    ).toBe(true);
  });

  it("rejects unapproved TvSportsLive player paths", async () => {
    await expect(
      testBrowser().runtimeStreams(
        "https://embed.st/redirect?url=https://private.invalid/",
        new AbortController().signal,
      ),
    ).rejects.toThrow("approved HTTPS source");
  });
});

describe("SportsBrowser lifecycle", () => {
  it("keeps a successful page result when tab cleanup fails", async () => {
    vi.stubGlobal("fetch", (input: string) => {
      const session = sessionResponse(input, "tab-cleanup");
      if (session !== null) return session;
      if (input.endsWith("/html")) {
        return Response.json({ html: "<title>Sports page</title>" });
      }
      return input.endsWith("/close")
        ? Response.json({ error: "tab already gone" }, { status: 404 })
        : Response.json({ status: "ok" });
    });

    await expect(
      testBrowser().html(
        "https://v2.streameast.ga/",
        new AbortController().signal,
      ),
    ).resolves.toBe("<title>Sports page</title>");
  });

  it("waits for an automatic TvSportsLive browser check to clear", async () => {
    let htmlReads = 0;
    vi.stubGlobal("fetch", (input: string) => {
      const session = sessionResponse(input, "tab-challenge");
      if (session !== null) return session;
      if (input.endsWith("/html")) {
        htmlReads += 1;
        return Response.json({
          html:
            htmlReads === 1
              ? "<title>Just a moment...</title>"
              : "<title>TvSportsLive</title>",
        });
      }
      return Response.json({ closed: true });
    });

    expect(
      await testBrowser().html(
        "https://tvsportslive.fr/",
        new AbortController().signal,
      ),
    ).toBe("<title>TvSportsLive</title>");
    expect(htmlReads).toBe(2);
  });

  it("starts its dedicated profile with extensions before opening a page", async () => {
    const requests: {
      url: string;
      method: string;
      body: RequestInit["body"] | null;
      authorization: string | null;
    }[] = [];
    vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
      requests.push({
        url: input,
        method: init?.method ?? "GET",
        body: init?.body ?? null,
        authorization: new Headers(init?.headers).get("authorization"),
      });
      const session = sessionResponse(input, "tab-new");
      if (session !== null) return session;
      return input.endsWith("/v1/tabs/tab-new/html")
        ? Response.json({ html: "<title>Ready</title>" })
        : Response.json({ closed: true });
    });

    expect(
      await testBrowser().html(
        "https://v2.streameast.ga/",
        new AbortController().signal,
      ),
    ).toBe("<title>Ready</title>");
    expect(requests.map((request) => request.url)).toEqual([
      "http://browser.test/v1/profiles/streambot/start",
      "http://browser.test/v1/tabs/open",
      "http://browser.test/v1/tabs/tab-new/html",
      "http://browser.test/v1/tabs/tab-new/close",
    ]);
    expect(requests[0]).toMatchObject({
      method: "POST",
      body: JSON.stringify({
        headed: false,
        extensions: true,
        viewport: { width: 1280, height: 720 },
      }),
    });
    expect(requests[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({
        sessionId: "sess-streambot",
        url: "https://v2.streameast.ga/",
      }),
    });
    expect(
      requests.every(
        ({ authorization }) => authorization === "Bearer test-token",
      ),
    ).toBe(true);
  });

  it("replaces a stale session after the browser service restarts", async () => {
    const opened: string[] = [];
    let starts = 0;
    vi.stubGlobal("fetch", (input: string, init?: RequestInit) => {
      if (input.endsWith("/v1/profiles/streambot/start")) {
        starts += 1;
        return Response.json({ id: starts === 1 ? "sess-old" : "sess-new" });
      }
      if (input.endsWith("/v1/tabs/open")) {
        const { sessionId } = z
          .object({ sessionId: z.string() })
          .parse(typeof init?.body === "string" ? JSON.parse(init.body) : null);
        opened.push(sessionId);
        return sessionId === "sess-old" && opened.length > 1
          ? new Response(null, { status: 404 })
          : Response.json({ tabId: `tab-${sessionId}` });
      }
      return input.endsWith("/html")
        ? Response.json({ html: "<title>Ready</title>" })
        : Response.json({ closed: true });
    });

    const browser = testBrowser();
    const signal = new AbortController().signal;
    await browser.html("https://v2.streameast.ga/", signal);
    expect(await browser.html("https://v2.streameast.ga/", signal)).toBe(
      "<title>Ready</title>",
    );
    expect(starts).toBe(2);
    expect(opened).toEqual(["sess-old", "sess-old", "sess-new"]);
  });

  it.each([
    { baseUrl: undefined, token: "test-token" },
    { baseUrl: "http://browser.test", token: undefined },
  ])("sends no request while unconfigured (%o)", async (config) => {
    const fetchSpy = vi.fn();
    vi.stubGlobal("fetch", fetchSpy);
    await expect(
      new SportsBrowser(config).html(
        "https://v2.streameast.ga/",
        new AbortController().signal,
      ),
    ).rejects.toThrow("Sports browser is not configured");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});

describe("SportsBrowser concurrent startup", () => {
  it("starts one dedicated session for simultaneous provider listings", async () => {
    let profileStarts = 0;
    vi.stubGlobal("fetch", async (input: string) => {
      if (input.endsWith("/v1/profiles/streambot/start")) {
        profileStarts += 1;
        await Promise.resolve();
        return Response.json({ id: "sess-shared" });
      }
      if (input.endsWith("/v1/tabs/open"))
        return Response.json({ id: "tab-shared" });
      return input.endsWith("/html")
        ? Response.json({ html: "<title>Ready</title>" })
        : Response.json({ closed: true });
    });

    const browser = testBrowser();
    const signal = new AbortController().signal;
    const pages = await Promise.all([
      browser.html("https://v2.streameast.ga/", signal),
      browser.html("https://v2.streameast.ga/", signal),
    ]);
    expect(pages).toEqual(["<title>Ready</title>", "<title>Ready</title>"]);
    expect(profileStarts).toBe(1);
  });

  it("finds a player frame from the unfiltered snapshot", async () => {
    const player = "https://streame.center/embed/ch1.php";
    const frameUrl = "https://streame.center/stream-east/hls.php?id=1";
    const stream = "https://edgestream1.pro/live/index.m3u8";
    const calls: { path: string; body: unknown }[] = [];
    vi.stubGlobal("fetch", async (input: string, init?: RequestInit) => {
      const path = input.replace("http://browser:7490", "");
      calls.push({
        path,
        body:
          typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
      });
      if (path.endsWith("/start")) return Response.json({ id: "sess-1" });
      if (path.endsWith("/open")) return Response.json({ id: "tab-1" });
      if (path.includes("/network")) return Response.json({ entries: [] });
      if (path.endsWith("/snapshot")) {
        return Response.json({
          nodes: [{ ref: "e2", tag: "iframe", childFrameUrl: frameUrl }],
        });
      }
      if (path.endsWith("/frame")) {
        return Response.json({ frame: { frameUrl } });
      }
      if (path.endsWith("/html")) {
        return Response.json({ html: `var streamUrl = "${stream}"` });
      }
      return Response.json({ ok: true });
    });

    const browser = new SportsBrowser({
      baseUrl: "http://browser:7490",
      token: "tok-streambot",
    });
    const result = await browser.runtimeStreams(
      player,
      new AbortController().signal,
    );
    expect(result).toEqual({
      resources: [stream],
      headers: { Referer: player },
    });
    expect(calls).toContainEqual({
      path: "/v1/tabs/tab-1/wait",
      body: { loadState: "domcontentloaded", timeoutMs: 10_000 },
    });
    expect(calls).toContainEqual({
      path: "/v1/tabs/tab-1/snapshot",
      body: undefined,
    });
  });
});
