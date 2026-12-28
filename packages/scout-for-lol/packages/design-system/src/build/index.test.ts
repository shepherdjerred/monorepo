import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request as httpRequest, type Server } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { gameAssetManifest } from "@scout-for-lol/data/browser-assets";
import { GameFactSchema } from "@scout-for-lol/data/game-facts/schema.ts";
import {
  ChampionTipsFileSchema,
  ChampionTipsIndexSchema,
} from "@scout-for-lol/data/tips/output/champion-tips.ts";
import { loadChampionTips } from "@scout-for-lol/data/tips/output/client.ts";
import type { Connect } from "vite";
import { afterEach, describe, expect, test } from "vitest";
import {
  copyScoutAssets,
  decodeScoutAssetRequestUrl,
  resolveScoutAssetSource,
  scoutAssetStreamFailureAction,
  scoutAssetsPlugin,
  type ScoutAssetServerHooks,
  verifyScoutAssetBucket,
} from "./index.ts";

const FONT_ASSET_URL = "/assets/scout/fonts/Spiegel-TTF/Spiegel_TT_Regular.ttf";

const serversToClose: Server[] = [];

afterEach(async () => {
  while (serversToClose.length > 0) {
    const server = serversToClose.pop();
    if (server !== undefined) {
      await new Promise<void>((done) => {
        server.close(() => {
          done();
        });
      });
    }
  }
});

async function waitUntil(
  predicate: () => boolean,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await Bun.sleep(10);
  }
}

async function startAssetTestServer(
  hooks: ScoutAssetServerHooks,
): Promise<number> {
  const handlers: Connect.NextHandleFunction[] = [];
  const plugin = scoutAssetsPlugin({ hooks });
  const fakePreviewServer = {
    config: { base: "/" },
    middlewares: {
      use(fn: Connect.NextHandleFunction) {
        handlers.push(fn);
      },
    },
  };
  if (typeof plugin.configurePreviewServer === "function") {
    await Reflect.apply(plugin.configurePreviewServer, {}, [fakePreviewServer]);
  }
  const middleware = handlers[0];
  if (middleware === undefined) {
    throw new Error("scoutAssetsPlugin did not register a middleware");
  }

  const server = createServer((req, res) => {
    Reflect.apply(middleware, undefined, [
      req,
      res,
      () => {
        res.statusCode = 404;
        res.end("unhandled");
      },
    ]);
  });
  serversToClose.push(server);

  await new Promise<void>((done) => {
    server.listen(0, "127.0.0.1", () => {
      done();
    });
  });
  const address = server.address();
  if (address === null || typeof address === "string") {
    throw new Error("Expected TCP server address");
  }
  return address.port;
}

describe("Scout asset request URLs", () => {
  test("rejects malformed percent encoding at the request boundary", () => {
    expect(decodeScoutAssetRequestUrl("/assets/scout/%ZZ.png")).toBeNull();
  });

  test("preserves valid encoded asset URLs", () => {
    expect(decodeScoutAssetRequestUrl("/assets/scout/Brand%20Mark.svg")).toBe(
      "/assets/scout/Brand Mark.svg",
    );
  });

  test("keeps resolved asset sources inside their declared root", () => {
    const root = "/srv/scout-assets";
    expect(resolveScoutAssetSource(root, "img/champion/Aatrox.png")).toBe(
      path.resolve(root, "img/champion/Aatrox.png"),
    );
    expect(resolveScoutAssetSource(root, "/etc/passwd")).toBeUndefined();
    expect(resolveScoutAssetSource(root, "../private.txt")).toBeUndefined();
    expect(resolveScoutAssetSource(root, "")).toBeUndefined();
  });

  test("ends unopened responses and destroys responses already in flight", () => {
    expect(scoutAssetStreamFailureAction(false)).toBe("not-found");
    expect(scoutAssetStreamFailureAction(true)).toBe("destroy");
  });
});

describe("emitted game facts", () => {
  test("ship beside the game images at game/<patch>/facts/<kind>/<key>.json", async () => {
    const outputRoot = await mkdtemp(path.resolve(tmpdir(), "scout-assets-"));
    try {
      await copyScoutAssets(outputRoot);
      await verifyScoutAssetBucket(outputRoot);
      const gameRoot = path.resolve(
        outputRoot,
        "assets/scout/game",
        gameAssetManifest.sourceVersion,
      );
      const samples = [
        ["champion", "Ahri"],
        ["ability", "Ahri-E"],
        ["item", "3118"],
        ["rune", "8112"],
        ["summoner-spell", "14"],
      ] as const;
      for (const [kind, key] of samples) {
        const fact = GameFactSchema.parse(
          await Bun.file(
            path.resolve(gameRoot, `facts/${kind}/${key}.json`),
          ).json(),
        );
        expect(`${fact.kind}/${fact.key}`).toBe(`${kind}/${key}`);
        expect(fact.patch).toBe(gameAssetManifest.sourceVersion);
      }
    } finally {
      await rm(outputRoot, { recursive: true, force: true });
    }
  }, 120_000);
});

describe("emitted tips", () => {
  test("ship as static JSON under /content/v1/tips, the index and every champion", async () => {
    const outputRoot = await mkdtemp(path.resolve(tmpdir(), "scout-content-"));
    try {
      await copyScoutAssets(outputRoot);
      const root = path.resolve(outputRoot, "content/v1/tips");
      const index = ChampionTipsIndexSchema.parse(
        await Bun.file(path.resolve(root, "index.json")).json(),
      );
      expect(index.champions.length).toBeGreaterThan(100);
      for (const entry of index.champions) {
        const file = ChampionTipsFileSchema.parse(
          await Bun.file(path.resolve(root, entry.file)).json(),
        );
        expect(file.champion).toBe(entry.key);
      }
      // Only the content the pages read: not the glossary or the lane files.
      expect(await Bun.file(path.resolve(root, "glossary.json")).exists()).toBe(
        false,
      );
    } finally {
      await rm(outputRoot, { recursive: true, force: true });
    }
  }, 120_000);

  test("are served by the dev and preview middleware, and a champion with no file is a 404", async () => {
    const port = await startAssetTestServer({});
    const root = `http://127.0.0.1:${port.toString()}`;
    const loaded = await loadChampionTips("Ahri", {
      root: `${root}/content/v1/tips`,
      cache: new Map(),
    });
    expect(loaded?.champion).toBe("Ahri");
    const missing = await fetch(
      `${root}/content/v1/tips/champions/Nobody.json`,
    );
    expect(missing.status).toBe(404);
    const index = await fetch(`${root}/content/v1/tips/index.json`);
    expect(index.status).toBe(200);
    expect(index.headers.get("content-type")).toContain("application/json");
    // The generated directory holds more than the content.
    const glossary = await fetch(`${root}/content/v1/tips/glossary.json`);
    expect(glossary.status).toBe(404);
    const escape = await fetch(
      `${root}/content/v1/tips/champions/..%2Findex.json`,
    );
    expect(escape.status).toBe(400);
  });
});

describe("Scout asset middleware stream lifecycle", () => {
  test("streams normal requests and cleans up mid-stream client aborts", async () => {
    let streamsCreated = 0;
    let openStreams = 0;
    const activeStreams: { destroy: () => void }[] = [];

    const port = await startAssetTestServer({
      async openReadStream(source, defaultOpenReadStream) {
        const stream = await defaultOpenReadStream(source, {
          highWaterMark: 1024,
        });
        streamsCreated += 1;
        openStreams += 1;
        activeStreams.push(stream);
        stream.once("close", () => {
          openStreams -= 1;
        });
        return stream;
      },
    });

    try {
      const response = await fetch(
        `http://127.0.0.1:${port.toString()}${FONT_ASSET_URL}`,
      );
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("font/ttf");
      const bytes = await response.arrayBuffer();
      expect(bytes.byteLength).toBeGreaterThan(10_000);

      await new Promise<void>((done, reject) => {
        const req = httpRequest(
          {
            hostname: "127.0.0.1",
            port,
            path: FONT_ASSET_URL,
            method: "GET",
          },
          (res) => {
            res.once("data", () => {
              req.destroy();
              done();
            });
          },
        );
        req.on("error", (error: NodeJS.ErrnoException) => {
          if (error.code === "ECONNRESET") {
            done();
            return;
          }
          reject(error);
        });
        req.end();
      });

      await waitUntil(() => openStreams === 0, 2000);

      expect(streamsCreated).toBe(2);
      expect(openStreams).toBe(0);
    } finally {
      for (const stream of activeStreams) {
        stream.destroy();
      }
    }
  });

  test("does not open or leak a file stream when the client aborts while stat is pending", async () => {
    let streamsCreated = 0;
    let openStreams = 0;
    let statFinishedCount = 0;
    const statEntered = Promise.withResolvers<boolean>();
    const releaseStat = Promise.withResolvers<boolean>();

    const port = await startAssetTestServer({
      async statFile(source, defaultStat) {
        statEntered.resolve(true);
        await releaseStat.promise;
        const info = await defaultStat(source);
        statFinishedCount += 1;
        return info;
      },
      async openReadStream(source, defaultOpenReadStream) {
        const stream = await defaultOpenReadStream(source);
        streamsCreated += 1;
        openStreams += 1;
        stream.once("close", () => {
          openStreams -= 1;
        });
        return stream;
      },
    });

    const req = httpRequest({
      hostname: "127.0.0.1",
      port,
      path: FONT_ASSET_URL,
      method: "GET",
    });
    req.on("error", () => {
      // Expected ECONNRESET after client abort.
    });
    req.end();

    await statEntered.promise;
    req.destroy();
    await Bun.sleep(30);
    releaseStat.resolve(true);

    await waitUntil(() => statFinishedCount > 0, 2000);
    await Bun.sleep(30);

    expect(statFinishedCount).toBe(1);
    expect(streamsCreated).toBe(0);
    expect(openStreams).toBe(0);
  });
});
