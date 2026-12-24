import { describe, expect, it } from "vitest";
import {
  BrowserSportsResolver,
  SportsProOnlyError,
} from "@shepherdjerred/streambot/sports/sports-resolver.ts";
import type { SportsPageRenderer } from "@shepherdjerred/streambot/sports/browser/sports-browser.ts";

/** Encode a playlist URL the way StreamEast's player script stores it. */
function streamEastEncoded(url: string): string {
  const reversed = Array.from(
    { length: url.length },
    (_, index) => url[url.length - 1 - index],
  ).join("");
  return btoa(reversed);
}

describe("BrowserSportsResolver", () => {
  it("extracts HLS only from an approved HTTPS media host and keeps the public page referer", async () => {
    const browser: SportsPageRenderer = {
      html: async (url) => {
        return url === "https://v2.streameast.ga/nfl/game/"
          ? '<title>Bears vs Packers | StreamEast</title><iframe src="https://streame.center/embed/ch1.php"></iframe>'
          : '<title>Bears vs Packers | StreamEast</title><video src="https://edgestream12.pro/live.m3u8?token=secret"></video>';
      },
      runtimeStreams: async () => ({ resources: [], headers: {} }),
    };
    const result = await new BrowserSportsResolver(browser).resolve(
      "https://v2.streameast.ga/nfl/game/",
      new AbortController().signal,
    );
    expect(result).toEqual({
      title: "Bears vs Packers",
      input: "https://edgestream12.pro/live.m3u8?token=secret",
      headers: { Referer: "https://streame.center/embed/ch1.php" },
    });
  });

  it("decodes the StreamEast player's reversed-base64 playlist without a runtime capture", async () => {
    const browser: SportsPageRenderer = {
      html: async () =>
        "<title>Bears vs Packers Live Stream Free - NFL</title>" +
        '<iframe id="sso-silent-frame" src="https://auth.streamea.st/sso-frame.php"></iframe>' +
        "<script>var streamUrl = (function(s){return atob(s).split('').reverse().join('')})('" +
        streamEastEncoded("https://u.steast.io/ps/c283/index.m3u8") +
        "');</script>",
      runtimeStreams: async () => {
        throw new Error("the inline playlist must not need a browser capture");
      },
    };
    const result = await new BrowserSportsResolver(browser).resolve(
      "https://v2.streameast.ga/nfl/bears-vs-packers/",
      new AbortController().signal,
    );
    expect(result).toEqual({
      title: "Bears vs Packers Live Stream Free - NFL",
      input: "https://u.steast.io/ps/c283/index.m3u8",
      // The playlist host answers 403 without the watch page as referer.
      headers: { Referer: "https://v2.streameast.ga/nfl/bears-vs-packers/" },
      // Its segments live on an image CDN with an `.image` suffix.
      inputOptions: [
        "-allowed_segment_extensions",
        "none,ts,m4s,m3u8",
        "-extension_picky",
        "0",
      ],
    });
  });

  it("does not trust a decoded playlist on an unapproved host", async () => {
    const browser: SportsPageRenderer = {
      html: async () =>
        "<script>var streamUrl = (function(s){return atob(s).split('').reverse().join('')})('" +
        streamEastEncoded("https://untrusted.invalid/ps/c283/index.m3u8") +
        "');</script>",
      runtimeStreams: async () => ({ resources: [], headers: {} }),
    };
    await expect(
      new BrowserSportsResolver(browser).resolve(
        "https://v2.streameast.ga/nfl/bears-vs-packers/",
        new AbortController().signal,
      ),
    ).rejects.toThrow("No supported live HLS stream");
  });

  it("rejects non-provider pages and does not follow unapproved embed hosts", async () => {
    let reads = 0;
    const browser: SportsPageRenderer = {
      html: async () => {
        reads += 1;
        return '<iframe src="https://untrusted.invalid/embed"></iframe>';
      },
      runtimeStreams: async () => ({ resources: [], headers: {} }),
    };
    const resolver = new BrowserSportsResolver(browser);
    await expect(
      resolver.resolve(
        "https://untrusted.invalid/game",
        new AbortController().signal,
      ),
    ).rejects.toThrow("approved HTTPS source");
    await expect(
      resolver.resolve(
        "https://tvsportslive.fr/game/",
        new AbortController().signal,
      ),
    ).rejects.toThrow("No supported live HLS stream");
    expect(reads).toBe(1);
  });

  it("finds a player-created HLS URL and preserves browser request headers", async () => {
    const htmlReads: string[] = [];
    const browser: SportsPageRenderer = {
      html: async (url) => {
        htmlReads.push(url);
        return url === "https://v2.streameast.ga/nfl/game/"
          ? '<title>Bears vs Packers | StreamEast</title><iframe src="https://streame.center/stream-east/ch49.php"></iframe>'
          : '<iframe src="https://streame.center/stream-east/ch49.php"></iframe>';
      },
      runtimeStreams: async (url) => ({
        resources:
          url === "https://streame.center/stream-east/ch49.php"
            ? ["https://edgestream12.pro/live.m3u8?token=secret"]
            : [],
        headers: {
          "User-Agent": "Chrome",
          Origin: "https://streame.center",
          Referer: "https://streame.center/stream-east/ch49.php",
        },
      }),
    };
    const result = await new BrowserSportsResolver(browser).resolve(
      "https://v2.streameast.ga/nfl/game/",
      new AbortController().signal,
    );

    expect(result).toEqual({
      title: "Bears vs Packers",
      input: "https://edgestream12.pro/live.m3u8?token=secret",
      headers: {
        "User-Agent": "Chrome",
        Origin: "https://streame.center",
        Referer: "https://streame.center/stream-east/ch49.php",
      },
    });
    expect(htmlReads).toEqual([
      "https://v2.streameast.ga/nfl/game/",
      "https://streame.center/stream-east/ch49.php",
    ]);
  });

  it("does not reopen nested player frames as top-level pages when capture is empty", async () => {
    const htmlReads: string[] = [];
    const runtimeReads: string[] = [];
    const browser: SportsPageRenderer = {
      html: async (url) => {
        htmlReads.push(url);
        return url ===
          "https://v2.streameast.ga/boxing/henry-cejudo-vs-javon-walton/"
          ? '<iframe src="https://streame.center/stream-east/ch49.php"></iframe>'
          : '<iframe src="https://v2.streameast.ga/"></iframe>';
      },
      runtimeStreams: async (url) => {
        runtimeReads.push(url);
        return { resources: [], headers: {} };
      },
    };

    await expect(
      new BrowserSportsResolver(browser).resolve(
        "https://v2.streameast.ga/boxing/henry-cejudo-vs-javon-walton/",
        new AbortController().signal,
      ),
    ).rejects.toThrow("No supported live HLS stream");
    expect(htmlReads).toEqual([
      "https://v2.streameast.ga/boxing/henry-cejudo-vs-javon-walton/",
      "https://streame.center/stream-east/ch49.php",
    ]);
    expect(runtimeReads).toEqual([
      "https://streame.center/stream-east/ch49.php",
    ]);
  });

  it("resolves a TvSportsLive player through its approved embed and scopes extensionless HLS options", async () => {
    const htmlReads: string[] = [];
    const runtimeReads: string[] = [];
    const browser: SportsPageRenderer = {
      html: async (url) => {
        htmlReads.push(url);
        return '<title>Ravens vs Cowboys – TvSportsLive</title><iframe src="https://embed.st/embed/admin/ppv-baltimore-ravens-at-dallas-cowboys/1"></iframe>';
      },
      runtimeStreams: async (url) => {
        runtimeReads.push(url);
        return {
          resources: ["https://lb16.strmd.st/secure/live/mono.m3u8"],
          headers: { Referer: "https://embed.st/", "User-Agent": "Chrome" },
        };
      },
    };

    const result = await new BrowserSportsResolver(browser).resolve(
      "https://tvsportslive.fr/baltimore-ravens-vs-dallas-cowboys-2/",
      new AbortController().signal,
    );

    expect(result).toEqual({
      title: "Ravens vs Cowboys",
      input: "https://lb16.strmd.st/secure/live/mono.m3u8",
      headers: { Referer: "https://embed.st/", "User-Agent": "Chrome" },
      inputOptions: [
        "-allowed_segment_extensions",
        "none,ts,m4s,m3u8",
        "-extension_picky",
        "0",
      ],
    });
    expect(htmlReads).toEqual([
      "https://tvsportslive.fr/baltimore-ravens-vs-dallas-cowboys-2/",
    ]);
    expect(runtimeReads).toEqual([
      "https://embed.st/embed/admin/ppv-baltimore-ravens-at-dallas-cowboys/1",
    ]);
  });
});

describe("StreamEast Pro-only events", () => {
  it("reports a watch page whose every stream is StreamEast Pro as subscriber-only", async () => {
    const browser: SportsPageRenderer = {
      html: async () =>
        '<ul><li class="se-stream is-pro is-active" data-stream-i="0"></li>' +
        '<li class="se-stream is-pro" data-stream-i="1"></li>' +
        '<li class="se-stream se-stream--share"></li></ul>',
      runtimeStreams: async () => ({ resources: [], headers: {} }),
    };
    await expect(
      new BrowserSportsResolver(browser).resolve(
        "https://v2.streameast.ga/other-events/fiji-vs-australia/",
        new AbortController().signal,
      ),
    ).rejects.toBeInstanceOf(SportsProOnlyError);
  });

  it("does not call a page with any free stream Pro-only", async () => {
    const browser: SportsPageRenderer = {
      html: async () =>
        '<ul><li class="se-stream" data-stream-i="0"></li>' +
        '<li class="se-stream is-pro" data-stream-i="1"></li></ul>',
      runtimeStreams: async () => ({ resources: [], headers: {} }),
    };
    const failure = new BrowserSportsResolver(browser).resolve(
      "https://v2.streameast.ga/nfl/bears-vs-packers/",
      new AbortController().signal,
    );
    await expect(failure).rejects.toThrow("No supported live HLS stream");
    await expect(failure).rejects.not.toBeInstanceOf(SportsProOnlyError);
  });
});
