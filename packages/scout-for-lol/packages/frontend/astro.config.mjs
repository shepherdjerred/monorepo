// @ts-check
import { defineConfig, envField } from "astro/config";
import { env } from "node:process";
import { resolve } from "path";
import { fileURLToPath } from "url";
import { readFileSync } from "node:fs";

import mdx from "@astrojs/mdx";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";
import icon from "astro-icon";
import sitemap from "@astrojs/sitemap";
import astroOpenGraphImages from "astro-opengraph-images";
import { scoutAssetsPlugin } from "@scout-for-lol/design-system/build";
import { satoriFontUrl } from "@scout-for-lol/design-system/satori/assets";
import { ogTemplate } from "./src/lib/og-template.tsx";

const dirname = fileURLToPath(new URL(".", import.meta.url));

// The champion pages render the committed snapshot v2. A build may be pointed
// at another snapshot's index.json (a test fixture, for rendering proof)
// without touching it.
const championMetaIndexFile =
  env.CHAMPION_META_SNAPSHOT_FILE !== undefined &&
  env.CHAMPION_META_SNAPSHOT_FILE !== ""
    ? resolve(dirname, env.CHAMPION_META_SNAPSHOT_FILE)
    : resolve(dirname, "src/data/generated/champion-meta/index.json");

// The generated champion tips the champion and matchup pages read at build time.
const championTipsDirectory = resolve(dirname, "../data/src/tips/generated");

const beaufortBold = readFileSync(
  fileURLToPath(satoriFontUrl("BeaufortForLoL-TTF/BeaufortforLOL-Bold.ttf")),
);
const spiegelRegular = readFileSync(
  fileURLToPath(satoriFontUrl("Spiegel-TTF/Spiegel_TT_Regular.ttf")),
);
const spiegelSemiBold = readFileSync(
  fileURLToPath(satoriFontUrl("Spiegel-TTF/Spiegel_TT_SemiBold.ttf")),
);

// Pages that are noindex (dashboard SPA + dev tooling) — excluded from the
// sitemap. They still receive a generated OG image (harmless; they carry the
// required og:* tags via SeoHead so the OG extractor doesn't error).
const isNoindexPath = (/** @type {string} */ page) =>
  /\/(app|dev)\//.test(page) || page.endsWith("/app") || page.endsWith("/dev");

// https://astro.build/config
export default defineConfig({
  compressHTML: true,
  devToolbar: { enabled: env.CI !== "true" },
  site: "https://scout-for-lol.com",
  // /commands and /docs were marketing pages before the documentation site
  // existed. Keep inbound links and bookmarks working by pointing them at
  // their replacements instead of 404ing.
  redirects: {
    "/commands": "/docs/reference/discord-commands/",
    "/commands/": "/docs/reference/discord-commands/",
  },
  env: {
    schema: {
      PUBLIC_PINTEREST_TAG_ID: envField.string({
        context: "client",
        access: "public",
        optional: true,
      }),
      PUBLIC_REDDIT_PIXEL_ID: envField.string({
        context: "client",
        access: "public",
        optional: true,
      }),
      // Content-addressed site archive (`scout-site@sha256:…`). Optional:
      // unset in local/dev builds, where Bugsink release stays undefined. It is
      // the only release identity baked in: no build number or commit, so an
      // unchanged rebuild reproduces the same bytes and Delivery retains it.
      PUBLIC_BUGSINK_RELEASE: envField.string({
        context: "client",
        access: "public",
        optional: true,
      }),
    },
  },
  integrations: [
    mdx(),
    react(),
    icon(),
    sitemap({ filter: (page) => !isNoindexPath(page) }),
    astroOpenGraphImages({
      options: {
        fonts: [
          {
            name: "Beaufort for LoL",
            weight: 700,
            style: "normal",
            data: beaufortBold,
          },
          {
            name: "Spiegel",
            weight: 400,
            style: "normal",
            data: spiegelRegular,
          },
          {
            name: "Spiegel",
            weight: 500,
            style: "normal",
            data: spiegelSemiBold,
          },
        ],
      },
      render: ogTemplate,
    }),
  ],
  vite: {
    define: {
      CHAMPION_META_INDEX_FILE: JSON.stringify(championMetaIndexFile),
      CHAMPION_TIPS_DIRECTORY: JSON.stringify(championTipsDirectory),
    },
    plugins: [tailwindcss(), scoutAssetsPlugin()],
    server: {
      // The browser audit needs a stable page during keyboard and visual checks.
      ...(env.CI === "true" ? { hmr: false } : {}),
      proxy: {
        "/trpc": {
          target: env.PUBLIC_APP_ORIGIN ?? "http://localhost:5180",
          changeOrigin: true,
        },
      },
    },
    assetsInclude: ["**/*.txt"],
    optimizeDeps: {
      // Don't pre-bundle these native modules - they're only used server-side
      exclude: ["@resvg/resvg-js", "satori"],
    },
    resolve: {
      alias: {
        // Replace resvg with a stub when importing in browser
        "@resvg/resvg-js": resolve(dirname, "src/resvg-stub.ts"),
        // Replace satori with a stub when importing in browser
        satori: resolve(dirname, "src/satori-stub.ts"),
        // Replace Node.js built-ins with empty modules for browser
        assert: resolve(dirname, "src/assert-stub.ts"),
      },
    },
  },
});
