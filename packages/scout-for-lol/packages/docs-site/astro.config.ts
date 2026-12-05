import { env } from "node:process";
import mdx from "@astrojs/mdx";
import react from "@astrojs/react";
import sitemap from "@astrojs/sitemap";
import starlight from "@astrojs/starlight";
import { defineConfig } from "astro/config";
import { scoutAssetsPlugin } from "@scout-for-lol/design-system/build";

/**
 * The content layer persists its data store (`data-store.json`) in `cacheDir`
 * and never keys it by environment, so a store written by one flavour is
 * replayed into the other, and concurrent Astro processes (a prod `typecheck`
 * or `lint` beside the beta `test:ci` build in one `turbo run`) race on its
 * atomic rename. Each flavour therefore owns its own cache directory.
 */
const flavor = env.PUBLIC_SCOUT_SITE_FLAVOR === "beta" ? "beta" : "prod";

const siteOrigin = env.PUBLIC_DOCS_SITE_ORIGIN ?? "https://scout-for-lol.com";
const posthogHeadAttrs = {
  "data-posthog-project-token": env.PUBLIC_POSTHOG_PROJECT_TOKEN,
  "data-posthog-api-host": env.PUBLIC_POSTHOG_API_HOST,
  "data-posthog-asset-host": env.PUBLIC_POSTHOG_ASSET_HOST,
  "data-posthog-site-key": env.PUBLIC_POSTHOG_SITE_KEY,
  "data-posthog-site-domain": env.PUBLIC_POSTHOG_SITE_DOMAIN,
  "data-posthog-session-replay": env.PUBLIC_POSTHOG_SESSION_REPLAY,
};

/**
 * Expressive Code options live in `ec.config.mjs`, not here: the ScoutQL
 * highlighting plugin is a function, and Starlight's `<Code>` component
 * re-creates the renderer from a JSON copy of this config, so a plugin
 * configured here fails the build with "Expressive Code options that are not
 * serializable to JSON".
 *
 * Sidebar links are resolved through Starlight's `pathWithBase()`, which
 * prepends `base` ("/docs/") on its own. Every group below therefore uses
 * `autogenerate`, and ordering comes from each page's `sidebar.order`
 * frontmatter — hand-written `link` values would have to omit the `/docs`
 * prefix, and getting that wrong silently produces `/docs/docs/...` 404s.
 */
export default defineConfig({
  // Starlight 0.43 stopped forcing `:where()` scoping; keep the specificity
  // these overrides and custom styles were written against.
  scopedStyleStrategy: "where",
  base: "/docs/",
  cacheDir: `./node_modules/.astro-${flavor}/`,
  build: {
    format: "directory",
    inlineStylesheets: "never",
  },
  devToolbar: { enabled: env.CI !== "true" },
  image: {
    layout: "constrained",
    responsiveStyles: true,
  },
  integrations: [
    sitemap(),
    react(),
    starlight({
      components: {
        Footer: "./src/components/overrides/Footer.astro",
        Header: "./src/components/overrides/Header.astro",
        PageFrame: "./src/components/overrides/PageFrame.astro",
        ThemeProvider: "./src/components/overrides/ThemeProvider.astro",
        ThemeSelect: "./src/components/overrides/ThemeSelect.astro",
      },
      customCss: ["./src/styles/scout.css"],
      description:
        "Learn how to install, configure, and get the most from Scout for League of Legends.",
      favicon: "/assets/scout/brand/compass.svg",
      head: [
        {
          tag: "meta",
          attrs: { name: "color-scheme", content: "light dark" },
        },
        {
          tag: "meta",
          attrs: { name: "theme-color", content: "#F0E6D2" },
        },
        {
          tag: "meta",
          attrs: {
            name: "apple-mobile-web-app-status-bar-style",
            content: "default",
          },
        },
        {
          tag: "link",
          attrs: {
            rel: "mask-icon",
            href: "/assets/scout/brand/emblem.svg",
            color: "#005A82",
          },
        },
        {
          tag: "script",
          attrs: {
            ...posthogHeadAttrs,
            defer: true,
            src: "/docs/posthog-bootstrap.js",
          },
        },
      ],
      lastUpdated: true,
      pagefind: true,
      sidebar: [
        {
          label: "Tutorials",
          items: [{ autogenerate: { directory: "tutorials" } }],
        },
        {
          label: "How-to guides",
          items: [{ autogenerate: { directory: "how-to" } }],
        },
        {
          label: "Reference",
          items: [{ autogenerate: { directory: "reference" } }],
        },
        {
          label: "Concepts",
          items: [{ autogenerate: { directory: "explanation" } }],
        },
      ],
      title: "Scout for LoL Docs",
    }),
    // Must come after starlight(): Starlight registers astro-expressive-code,
    // which requires that it be set up before mdx().
    mdx(),
  ],
  output: "static",
  /**
   * `reference/scoutql-metrics` was the SELECT vocabulary page back when the
   * language had a fixed 56-metric enum. ScoutQL v2 dissolved that enum into
   * ordinary SQL aggregates, so the page became `scoutql-functions` — but the
   * old URL is in Discord messages, bookmarks, and the design-audit route
   * list, so it keeps resolving.
   *
   * Route keys are base-relative (Astro prepends `base` itself); destinations
   * are not, so the target carries `/docs/` explicitly.
   */
  redirects: {
    "/reference/scoutql-metrics": "/docs/reference/scoutql-functions/",
  },
  site: siteOrigin,
  trailingSlash: "always",
  vite: {
    // Keep Vite's dep-optimization cache per flavor alongside Astro's cacheDir
    // so concurrent prod `build` and beta `test:ci` builds never race on
    // `node_modules/.vite/deps`.
    cacheDir: `./node_modules/.vite-${flavor}/`,
    plugins: [scoutAssetsPlugin()],
    server: {
      proxy: {
        "/trpc": {
          target: env.PUBLIC_APP_ORIGIN ?? "http://localhost:5180",
          changeOrigin: true,
        },
      },
    },
  },
});
