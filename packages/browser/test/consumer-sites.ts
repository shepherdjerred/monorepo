import type { BrowserContext, Route } from "patchright-core";
import type {
  BrowserEngineAdapter,
  PersistentLaunchOptions,
} from "#engine/adapter.ts";
import { ChromiumAdapter } from "#engine/chromium.ts";

/** Local copies of the pages the cluster consumers drive, served at their real origins. */
export const PLAYER_PAGE_URL = "https://streame.center/embed/ch1.php";
export const PLAYER_FRAME_URL =
  "https://streame.center/stream-east/hls.php?id=1";
export const EMBED_PAGE_URL = "https://embed.st/embed/admin/match-1/1";
export const EMBED_STREAM_URL =
  "https://lb1.strmd.st/live/master.m3u8?token=fixture";
export const FRAME_STREAM_URL =
  "https://edgestream1.pro/live/index.m3u8?token=fixture";
export const SUBTITLE_ID = "sid1";
export const SUBTITLE_URL = "https://dl.subhd.me/file.srt";

const PLAY_SVG =
  '<svg style="cursor:pointer" width="80" height="80" viewBox="0 0 80 80" onclick="play()"><circle cx="40" cy="40" r="38"/></svg>';

const PAGES: Readonly<Record<string, string>> = {
  [PLAYER_PAGE_URL]: `<title>Player</title><h1>Channel 1</h1><iframe src="${PLAYER_FRAME_URL}" width="640" height="360"></iframe>`,
  [PLAYER_FRAME_URL]: `<title>Frame</title><div id="state">idle</div>${PLAY_SVG}<script>var streamUrl = "${FRAME_STREAM_URL}"; function play(){ document.querySelector('#state').textContent = 'playing'; }</script>`,
  [EMBED_PAGE_URL]: `<title>Embed</title><button aria-label="Play" onclick="fetch('${EMBED_STREAM_URL}')">▶</button><iframe src="https://ads.example/banner"></iframe>`,
  "https://ads.example/banner":
    '<title>Ad</title><button aria-label="Play">ad</button>',
  [`https://subhd.tv/a/${SUBTITLE_ID}`]:
    '<title>Subtitle</title><script>window.jQuery = {};</script><button class="subtitle-prepare-download">下载</button>',
  [`https://subhd.tv/down/${SUBTITLE_ID}`]: "<title>Download</title><p>ok</p>",
};

const JSON_POSTS: Readonly<Record<string, object>> = {
  "https://subhd.tv/api/sub/prepare-download": {
    success: true,
    url: `/down/${SUBTITLE_ID}`,
  },
  "https://subhd.tv/api/sub/down": { success: true, url: SUBTITLE_URL },
};

async function serveFixture(route: Route): Promise<void> {
  const url = route.request().url();
  const page = PAGES[url];
  if (page !== undefined) {
    await route.fulfill({
      contentType: "text/html; charset=utf-8",
      body: `<!doctype html>${page}`,
    });
    return;
  }
  const payload = JSON_POSTS[url];
  if (payload !== undefined && route.request().method() === "POST") {
    await route.fulfill({ json: payload });
    return;
  }
  if (url === EMBED_STREAM_URL) {
    await route.fulfill({
      headers: { "access-control-allow-origin": "*" },
      contentType: "application/vnd.apple.mpegurl",
      body: "#EXTM3U\n",
    });
    return;
  }
  await route.fulfill({ status: 404, body: "not a fixture" });
}

async function withFixtures(
  pending: Promise<BrowserContext>,
): Promise<BrowserContext> {
  const context = await pending;
  await context.route("**/*", serveFixture);
  return context;
}

/** Real Chromium whose network answers only from the pages above. */
export function consumerSitesAdapter(): BrowserEngineAdapter {
  const chromium = new ChromiumAdapter();
  const launch = chromium.launchPersistentContext;
  return Object.assign(chromium, {
    launchPersistentContext: (options: PersistentLaunchOptions) =>
      withFixtures(launch(options)),
  });
}
