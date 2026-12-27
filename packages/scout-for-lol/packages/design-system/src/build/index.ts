import {
  cp,
  mkdir,
  open,
  stat,
  writeFile,
  type FileHandle,
} from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { gameAssetManifest } from "@scout-for-lol/data/browser-assets";
import {
  GameFactSchema,
  gameFactPath,
} from "@scout-for-lol/data/game-facts/schema.ts";
import {
  ChampionTipsFileSchema,
  ChampionTipsIndexSchema,
  championTipsPath,
} from "@scout-for-lol/data/tips/output/champion-tips.ts";
import { TIPS_CONTENT_ROOT } from "@scout-for-lol/data/tips/output/client.ts";
import type { Connect, Plugin } from "vite";
import { SCOUT_THEME_BOOTSTRAP_SCRIPT } from "#src/runtime/bootstrap.ts";

const packageRoot = path.resolve(
  fileURLToPath(new URL(".", import.meta.url)),
  "../..",
);
const dataAssetsRoot = path.resolve(
  packageRoot,
  "../data/src/data-dragon/assets",
);
const ownedAssetsRoot = path.resolve(packageRoot, "assets");
const generatedTipsRoot = path.resolve(
  packageRoot,
  "../data/src/tips/generated",
);

const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".svg": "image/svg+xml",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
};

function mimeType(filePath: string): string {
  return MIME_TYPES[path.extname(filePath)] ?? "application/octet-stream";
}

export function resolveScoutAssetSource(
  root: string,
  relativePath: string,
): string | undefined {
  if (relativePath.length === 0 || path.isAbsolute(relativePath)) {
    return undefined;
  }
  const source = path.resolve(root, relativePath);
  const pathFromRoot = path.relative(root, source);
  if (
    pathFromRoot === "" ||
    pathFromRoot === ".." ||
    pathFromRoot.startsWith(`..${path.sep}`) ||
    path.isAbsolute(pathFromRoot)
  ) {
    return undefined;
  }
  return source;
}

/**
 * The generated tips the app and the site fetch: the index and one file per
 * champion. The generated directory also holds the glossary; only the index
 * and per-champion files are served as content.
 */
function sourceForContentUrl(url: string): string | undefined {
  const prefix = `${TIPS_CONTENT_ROOT}/`;
  if (!url.startsWith(prefix)) return undefined;
  const relativePath = url.slice(prefix.length);
  if (relativePath !== "index.json" && !relativePath.startsWith("champions/")) {
    return undefined;
  }
  return resolveScoutAssetSource(generatedTipsRoot, relativePath);
}

function sourceForUrl(url: string): string | undefined {
  const contentSource = sourceForContentUrl(url);
  if (contentSource !== undefined) return contentSource;
  const gamePrefix = `/assets/scout/game/${gameAssetManifest.sourceVersion}/`;
  if (url.startsWith(gamePrefix)) {
    return resolveScoutAssetSource(
      dataAssetsRoot,
      url.slice(gamePrefix.length),
    );
  }
  const fontPrefix = "/assets/scout/fonts/";
  if (url.startsWith(fontPrefix))
    return resolveScoutAssetSource(
      path.resolve(ownedAssetsRoot, "fonts"),
      url.slice(fontPrefix.length),
    );
  const ranksPrefix = "/assets/scout/shared/ranks/";
  const mapsPrefix = "/assets/scout/maps/";
  if (url.startsWith(mapsPrefix))
    return resolveScoutAssetSource(
      path.resolve(ownedAssetsRoot, "maps"),
      url.slice(mapsPrefix.length),
    );
  if (url.startsWith(ranksPrefix))
    return resolveScoutAssetSource(
      path.resolve(ownedAssetsRoot, "ranks"),
      url.slice(ranksPrefix.length),
    );
  const brandPrefix = "/assets/scout/brand/";
  if (url.startsWith(brandPrefix) && !url.endsWith("theme-bootstrap.js"))
    return resolveScoutAssetSource(
      path.resolve(ownedAssetsRoot, "brand"),
      url.slice(brandPrefix.length),
    );
  return undefined;
}

export function decodeScoutAssetRequestUrl(url: string): string | null {
  try {
    return decodeURIComponent(url);
  } catch (error) {
    if (error instanceof URIError) return null;
    throw error;
  }
}

export function scoutAssetStreamFailureAction(
  headersSent: boolean,
): "not-found" | "destroy" {
  return headersSent ? "destroy" : "not-found";
}

type ScoutAssetReadStream = ReturnType<FileHandle["createReadStream"]>;

export type DefaultOpenReadStream = (
  source: string,
  options?: { highWaterMark?: number },
) => Promise<ScoutAssetReadStream>;

async function openFileReadStream(
  source: string,
  options?: { highWaterMark?: number },
): Promise<ScoutAssetReadStream> {
  const handle = await open(source, "r");
  return handle.createReadStream(options);
}

export type ScoutAssetServerHooks = {
  readonly statFile?: (
    source: string,
    defaultStat: typeof stat,
  ) => Promise<unknown>;
  readonly openReadStream?: (
    source: string,
    defaultOpenReadStream: DefaultOpenReadStream,
  ) => Promise<ScoutAssetReadStream>;
};

function serveScoutAssetFile(
  source: string,
  response: Parameters<Connect.NextHandleFunction>[1],
  hooks: ScoutAssetServerHooks,
): void {
  let closed = false;
  response.once("close", () => {
    closed = true;
  });
  const isResponseClosed = (): boolean =>
    closed || response.destroyed || response.writableEnded;

  async function serve(): Promise<void> {
    try {
      await (hooks.statFile ? hooks.statFile(source, stat) : stat(source));
      if (isResponseClosed()) {
        return;
      }
      const stream = hooks.openReadStream
        ? await hooks.openReadStream(source, openFileReadStream)
        : await openFileReadStream(source);
      const destroyStream = (): void => {
        if (!stream.destroyed) {
          stream.destroy();
        }
      };
      if (isResponseClosed()) {
        destroyStream();
        return;
      }
      response.setHeader("content-type", mimeType(source));
      stream.on("error", () => {
        if (isResponseClosed()) {
          destroyStream();
          return;
        }
        if (scoutAssetStreamFailureAction(response.headersSent) === "destroy") {
          response.destroy();
          return;
        }
        response.statusCode = 404;
        response.end("Not found");
      });
      response.once("close", destroyStream);
      stream.pipe(response);
    } catch {
      if (isResponseClosed()) {
        return;
      }
      response.statusCode = 404;
      response.end("Not found");
    }
  }

  void serve();
}

function configureAssetServer(
  middlewares: Connect.Server,
  base: string,
  hooks: ScoutAssetServerHooks = {},
): void {
  const basePrefix = base === "/" ? "" : base.replace(/\/$/, "");
  middlewares.use((request, response, next) => {
    const requestPath = request.url?.split("?")[0];
    const url =
      basePrefix.length > 0 &&
      requestPath?.startsWith(`${basePrefix}/`) === true
        ? requestPath.slice(basePrefix.length)
        : requestPath;
    if (url === "/assets/scout/brand/theme-bootstrap.js") {
      response.setHeader("content-type", "text/javascript; charset=utf-8");
      response.end(SCOUT_THEME_BOOTSTRAP_SCRIPT);
      return;
    }
    if (url === undefined) {
      next();
      return;
    }
    const decodedUrl = decodeScoutAssetRequestUrl(url);
    if (decodedUrl === null || decodedUrl.includes("..")) {
      response.statusCode = 400;
      response.end("Invalid asset path");
      return;
    }
    const source = sourceForUrl(decodedUrl);
    if (source === undefined) {
      next();
      return;
    }
    serveScoutAssetFile(source, response, hooks);
  });
}

export function scoutAssetsPlugin(
  options: { emit?: boolean; hooks?: ScoutAssetServerHooks } = {},
): Plugin {
  let outputRoot = "";
  return {
    name: "scout-shared-assets",
    configResolved(config) {
      outputRoot = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      configureAssetServer(
        server.middlewares,
        server.config.base,
        options.hooks,
      );
    },
    configurePreviewServer(server) {
      configureAssetServer(
        server.middlewares,
        server.config.base,
        options.hooks,
      );
    },
    async closeBundle() {
      if (options.emit === true) {
        await copyScoutAssets(outputRoot);
      }
    },
  };
}

export async function copyScoutAssets(outputRoot: string): Promise<void> {
  const root = path.resolve(outputRoot, "assets/scout");
  const gameRoot = path.resolve(root, "game", gameAssetManifest.sourceVersion);
  const dirs: readonly [string, string][] = [
    [path.resolve(ownedAssetsRoot, "maps"), path.resolve(root, "maps")],
    [path.resolve(dataAssetsRoot, "img"), path.resolve(gameRoot, "img")],
    // Per-entity tooltip facts, served at game/<patch>/facts/<kind>/<key>.json.
    [path.resolve(dataAssetsRoot, "facts"), path.resolve(gameRoot, "facts")],
    [path.resolve(ownedAssetsRoot, "fonts"), path.resolve(root, "fonts")],
    [
      path.resolve(ownedAssetsRoot, "ranks"),
      path.resolve(root, "shared/ranks"),
    ],
    [path.resolve(ownedAssetsRoot, "brand"), path.resolve(root, "brand")],
  ];
  await Promise.all(
    dirs.map(([src, dst]) => cp(src, dst, { recursive: true })),
  );
  await mkdir(path.resolve(root, "brand"), { recursive: true });
  await writeFile(
    path.resolve(root, "brand/theme-bootstrap.js"),
    SCOUT_THEME_BOOTSTRAP_SCRIPT,
  );
  await copyScoutContent(outputRoot);
}

/**
 * The generated tips as static JSON at `/content/v1/tips/`: the index and one
 * file per champion, read by the app from the site origin instead of bundled
 * into its JavaScript.
 */
async function copyScoutContent(outputRoot: string): Promise<void> {
  const root = path.resolve(outputRoot, TIPS_CONTENT_ROOT.slice(1));
  await mkdir(root, { recursive: true });
  await Promise.all([
    cp(
      path.resolve(generatedTipsRoot, "index.json"),
      path.resolve(root, "index.json"),
    ),
    cp(
      path.resolve(generatedTipsRoot, "champions"),
      path.resolve(root, "champions"),
      { recursive: true },
    ),
  ]);
}

export async function verifyScoutAssetBucket(
  outputRoot: string,
): Promise<void> {
  for (const asset of gameAssetManifest.assets) {
    const assetPath = path.resolve(
      outputRoot,
      "assets/scout/game",
      gameAssetManifest.sourceVersion,
      asset.relativePath,
    );
    await stat(assetPath);
    const bytes = new Uint8Array(await Bun.file(assetPath).arrayBuffer());
    const hasher = new Bun.CryptoHasher("sha256");
    hasher.update(bytes);
    const actualHash = hasher.digest("hex");
    if (actualHash !== asset.sha256) {
      throw new Error(
        `Built Scout asset ${asset.relativePath} has SHA-256 ${actualHash}, expected ${asset.sha256}`,
      );
    }
  }
  await verifyGameFactFiles(outputRoot);
  await verifyTipsFiles(outputRoot);
  for (const relPath of [
    "assets/scout/brand/emblem.svg",
    "assets/scout/brand/theme-bootstrap.js",
    "assets/scout/fonts/Spiegel-TTF/Spiegel_TT_Regular.ttf",
    "assets/scout/shared/ranks/Rank=Challenger.png",
  ]) {
    await stat(path.resolve(outputRoot, relPath));
  }
}

/** One emitted fact file per kind must exist and parse as the entity it names. */
const FACT_SAMPLES = [
  ["champion", "Ahri"],
  ["ability", "Ahri-E"],
  ["item", "3118"],
  ["rune", "8112"],
  ["summoner-spell", "14"],
] as const;

async function verifyGameFactFiles(outputRoot: string): Promise<void> {
  for (const [kind, key] of FACT_SAMPLES) {
    const factPath = path.resolve(
      outputRoot,
      "assets/scout/game",
      gameAssetManifest.sourceVersion,
      gameFactPath(kind, key),
    );
    const fact = GameFactSchema.parse(await Bun.file(factPath).json());
    if (fact.kind !== kind || fact.key !== key) {
      throw new Error(
        `Built game fact ${factPath} holds ${fact.kind}/${fact.key}`,
      );
    }
  }
}

/**
 * The emitted tips must be the whole generated set: the index parses, and every
 * champion it lists exists and parses as that champion.
 */
async function verifyTipsFiles(outputRoot: string): Promise<void> {
  const root = path.resolve(outputRoot, TIPS_CONTENT_ROOT.slice(1));
  const index = ChampionTipsIndexSchema.parse(
    await Bun.file(path.resolve(root, "index.json")).json(),
  );
  for (const entry of index.champions) {
    const tipPath = path.resolve(root, championTipsPath(entry.key));
    const file = ChampionTipsFileSchema.parse(await Bun.file(tipPath).json());
    if (file.champion !== entry.key) {
      throw new Error(`Built tips file ${tipPath} holds ${file.champion}`);
    }
  }
}
