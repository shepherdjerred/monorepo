import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { satteri } from "@astrojs/markdown-satteri";
import sitemap from "@astrojs/sitemap";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { z } from "astro/zod";
import mermaid from "astro-mermaid";

import { wikiLinksPlugin } from "./src/lib/wiki-links.ts";
import { wikiRedirects } from "./src/lib/wiki-redirects.ts";

const wikiRoot = new URL("./", import.meta.url).pathname;
const analyticsRegistry = z
  .object({ projectToken: z.string().min(1) })
  .parse(
    JSON.parse(
      readFileSync(
        new URL("../../../config/analytics-sites.json", import.meta.url),
        "utf8",
      ),
    ),
  );
const analyticsProjectToken = analyticsRegistry.projectToken;
const turboHash = process.env.TURBO_HASH;

export default defineConfig({
  vite: {
    define:
      turboHash != null && turboHash.length > 0
        ? {
            "import.meta.env.PUBLIC_BUGSINK_RELEASE": JSON.stringify(
              `wiki-sjer-red@turbo:${turboHash}`,
            ),
          }
        : {},
  },
  // Starlight 0.43 stopped forcing `:where()` scoping; keep the specificity
  // these overrides and custom styles were written against.
  scopedStyleStrategy: "where",
  build: {
    format: "directory",
    inlineStylesheets: "never",
  },
  image: {
    layout: "constrained",
    responsiveStyles: true,
  },
  integrations: [
    mermaid({
      autoTheme: true,
      enableLog: false,
      mermaidConfig: {
        securityLevel: "strict",
      },
    }),
    sitemap(),
    starlight({
      components: { Head: "./src/components/Head.astro" },
      customCss: ["./src/styles/custom.css"],
      description:
        "A terse, visual map of Jerred's monorepo, infrastructure, and engineering decisions.",
      head: [
        {
          tag: "link",
          attrs: {
            rel: "alternate icon",
            href: "/favicon.ico",
            sizes: "16x16 32x32",
          },
        },
        {
          tag: "link",
          attrs: {
            rel: "apple-touch-icon",
            sizes: "180x180",
            href: "/apple-touch-icon.png",
          },
        },
        {
          tag: "link",
          attrs: { rel: "manifest", href: "/site.webmanifest" },
        },
        {
          tag: "script",
          attrs: {
            defer: true,
            src: "https://t.sjer.red/t.js",
            "data-site": "wiki",
            "data-token": analyticsProjectToken,
            "data-ingest": "https://t.sjer.red",
            "data-allowed-hosts": "wiki.sjer.red",
          },
        },
      ],
      editLink: {
        baseUrl:
          "https://github.com/shepherdjerred/monorepo/edit/main/packages/docs/wiki/",
      },
      favicon: "/favicon.svg",
      lastUpdated: true,
      routeMiddleware: fileURLToPath(
        new URL("src/page-dates.ts", import.meta.url),
      ),
      markdown: {
        processedDirs: [".."],
      },
      pagefind: true,
      sidebar: [
        {
          items: [{ autogenerate: { directory: "tutorials" } }],
          label: "Tutorials",
        },
        {
          items: [{ autogenerate: { directory: "how-to" } }],
          label: "How-to guides",
        },
        {
          items: [{ autogenerate: { directory: "reference" } }],
          label: "Reference",
        },
        {
          items: [{ autogenerate: { directory: "explanation" } }],
          label: "Concepts",
        },
      ],
      social: [
        {
          href: "https://github.com/shepherdjerred/monorepo",
          icon: "github",
          label: "Monorepo on GitHub",
        },
      ],
      title: "Jerred's Systems Wiki",
    }),
  ],
  markdown: {
    processor: satteri({
      mdastPlugins: [wikiLinksPlugin(wikiRoot)],
    }),
  },
  output: "static",
  redirects: wikiRedirects,
  prefetch: {
    defaultStrategy: "hover",
    prefetchAll: true,
  },
  site: "https://wiki.sjer.red",
  trailingSlash: "always",
});
