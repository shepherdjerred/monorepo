import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { SnapshotNodeSchema } from "#contract/schemas.ts";
import { BrowserManager } from "#core/manager.ts";
import { createBearerScopeResolver, createBrowserApp } from "#server/app.ts";
import {
  consumerSitesAdapter,
  EMBED_PAGE_URL,
  EMBED_STREAM_URL,
  FRAME_STREAM_URL,
  PLAYER_FRAME_URL,
  PLAYER_PAGE_URL,
  SUBTITLE_ID,
} from "./consumer-sites.ts";

const IdSchema = z.object({ id: z.string() });
const NodesSchema = z.object({ nodes: z.array(SnapshotNodeSchema) });
const HtmlSchema = z.object({ html: z.string() });
const NetworkSchema = z.object({
  entries: z.array(
    z.object({
      url: z.string(),
      status: z.number(),
      requestHeaders: z.record(z.string(), z.string()),
    }),
  ),
});

describe("cluster consumers over the /v1 REST API with real Chromium", () => {
  let tmpDir: string;
  let manager: BrowserManager;
  let app: ReturnType<typeof createBrowserApp>;

  async function call(
    token: string,
    route: string,
    body?: object,
  ): Promise<unknown> {
    const response = await app.request(route, {
      method: body === undefined ? "GET" : "POST",
      headers: {
        authorization: `Bearer ${token}`,
        "content-type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    const payload: unknown = await response.json();
    expect({ route, status: response.status, payload }).toMatchObject({
      status: 200,
    });
    return payload;
  }

  async function open(token: string, profile: string, url: string) {
    const session = IdSchema.parse(
      await call(token, `/v1/profiles/${profile}/start`, {
        headed: false,
        extensions: false,
      }),
    );
    const tab = IdSchema.parse(
      await call(token, "/v1/tabs/open", { sessionId: session.id, url }),
    );
    return { sessionId: session.id, tab: `/v1/tabs/${tab.id}` };
  }

  beforeAll(async () => {
    tmpDir = await mkdtemp(path.join(os.tmpdir(), "browser-rest-"));
    manager = new BrowserManager({
      hostKind: "cluster",
      adapter: consumerSitesAdapter(),
      profilesDir: path.join(tmpDir, "profiles"),
      extensionsDir: path.join(tmpDir, "extensions"),
      browsersDir: path.join(tmpDir, "browsers"),
      recordingsDir: path.join(tmpDir, "recordings"),
      reportsDir: path.join(tmpDir, "reports"),
    });
    await manager.init();
    app = createBrowserApp({
      manager,
      resolveScope: createBearerScopeResolver(
        new Map([
          ["tok-streambot", "streambot"],
          ["tok-media", "media"],
          ["tok-bazarr", "bazarr"],
        ]),
      ),
    });
  }, 30_000);

  afterAll(async () => {
    await manager.shutdown();
    await rm(tmpDir, { recursive: true, force: true });
  }, 30_000);

  it("gives Streambot the frame details it needs to reach an embedded player", async () => {
    const token = "tok-streambot";
    const { tab } = await open(token, "streambot", PLAYER_PAGE_URL);
    await call(token, `${tab}/wait`, {
      loadState: "load",
      timeoutMs: 10_000,
    });

    const { nodes } = NodesSchema.parse(await call(token, `${tab}/snapshot`));
    const iframe = nodes.find((node) => node.tag === "iframe");
    expect(iframe).toMatchObject({
      frameUrl: PLAYER_PAGE_URL,
      childFrameUrl: PLAYER_FRAME_URL,
    });
    const play = nodes.find((node) => node.tag === "svg");
    expect(play).toMatchObject({ frameUrl: PLAYER_FRAME_URL });
    expect(play?.ref).toMatch(/^f\d+e\d+$/u);

    expect(
      await call(token, `${tab}/action`, { kind: "click", ref: play?.ref }),
    ).toMatchObject({ success: true, result: { clicked: true } });

    expect(
      await call(token, `${tab}/frame`, { target: iframe?.ref }),
    ).toMatchObject({ frame: { frameUrl: PLAYER_FRAME_URL } });
    const inFrame = HtmlSchema.parse(await call(token, `${tab}/html`));
    expect(inFrame.html).toContain(FRAME_STREAM_URL);
    expect(inFrame.html).toContain('<div id="state">playing</div>');

    await call(token, `${tab}/frame`, { target: "main" });
    const inMain = HtmlSchema.parse(await call(token, `${tab}/html`));
    expect(inMain.html).toContain("Channel 1");

    const { entries } = NetworkSchema.parse(
      await call(token, `${tab}/network?filter=hls.php`),
    );
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ url: PLAYER_FRAME_URL, status: 200 });
    expect(entries[0]?.requestHeaders["user-agent"]).toContain("Chrome/");
    expect(entries[0]?.requestHeaders["referer"]).toBe(PLAYER_PAGE_URL);
    await call(token, `${tab}/close`, {});
  }, 60_000);

  it("captures the unredacted stream request after the main frame's Play click", async () => {
    const token = "tok-streambot";
    const { tab } = await open(token, "streambot", EMBED_PAGE_URL);
    await call(token, `${tab}/wait`, { loadState: "load", timeoutMs: 10_000 });
    const { nodes } = NodesSchema.parse(await call(token, `${tab}/snapshot`));
    const plays = nodes.filter((n) => n.role === "button" && n.name === "Play");
    expect(plays.map((node) => node.frameUrl)).toEqual([
      EMBED_PAGE_URL,
      "https://ads.example/banner",
    ]);
    await call(token, `${tab}/action`, { kind: "click", ref: plays[0]?.ref });
    await expect
      .poll(
        async () =>
          NetworkSchema.parse(
            await call(token, `${tab}/network?filter=m3u8&limit=100`),
          ).entries.map(({ url, status }) => ({ url, status })),
        { timeout: 10_000 },
      )
      .toEqual([{ url: EMBED_STREAM_URL, status: 200 }]);
    await call(token, `${tab}/close`, {});
  }, 60_000);

  it("lets Bazarr and Media share the running subhd profile", async () => {
    const url = `https://subhd.tv/a/${SUBTITLE_ID}`;
    const bazarr = await open("tok-bazarr", "subhd", url);
    const media = await open("tok-media", "subhd", url);
    expect(media.sessionId).toBe(bazarr.sessionId);
    for (const [token, { tab }] of [
      ["tok-bazarr", bazarr],
      ["tok-media", media],
    ] as const) {
      expect(
        await call(token, `${tab}/evaluate`, {
          expression:
            "(async()=>{const r=await fetch('/api/sub/prepare-download',{method:'POST'});return await r.json()})()",
        }),
      ).toMatchObject({
        result: { success: true, url: `/down/${SUBTITLE_ID}` },
      });
      await call(token, `${tab}/close`, {});
    }

    const denied = await app.request("/v1/profiles/subhd/start", {
      method: "POST",
      headers: { authorization: "Bearer tok-streambot" },
      body: "{}",
    });
    expect(denied.status).toBe(403);
  }, 60_000);
});
