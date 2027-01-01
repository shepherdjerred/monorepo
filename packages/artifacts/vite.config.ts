import { createConsoleViteConfig } from "@shepherdjerred/console-client/vite";
import { THEME_BOOTSTRAP_INLINE_SCRIPT } from "@shepherdjerred/console-ui/theme.ts";
import type { Plugin } from "vite";

/**
 * Replaces the formatted `<script>` theme bootstrap in `index.html` with the
 * exact byte-for-byte `THEME_BOOTSTRAP_INLINE_SCRIPT` hashed by `appPolicy()`
 * in `src/domain/csp.ts`, so HTML formatting never breaks the CSP SHA-256 hash.
 */
function exactThemeBootstrapScript(): Plugin {
  return {
    name: "artifacts-exact-theme-bootstrap-script",
    transformIndexHtml(html) {
      return html.replace(
        /<script>[\s\S]*?ops-theme[\s\S]*?<\/script>/u,
        `<script>${THEME_BOOTSTRAP_INLINE_SCRIPT}</script>`,
      );
    },
  };
}

/**
 * The app host serves `dist/client` (see `src/server/`). In development the
 * Vite server proxies the API to a running service on 7440.
 */
export default createConsoleViteConfig({
  port: 7441,
  apiPort: 7440,
  proxyRoutes: ["/trpc", "/api", "/agent"],
  plugins: [exactThemeBootstrapScript()],
  // rehype-katex and Mermaid each declare an older KaTeX range. Bundle the one
  // copy that also supplies katex.min.css: 0.18 renamed its internal classes.
  dedupe: ["katex"],
  worker: { format: "es" },
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              // zod and the module that configures it are one chunk, which
              // every chunk that builds a schema imports. A chunk runs after
              // the chunks it imports, so without this group the entry
              // chunk's configuration would run after console-ui's shared
              // chunk had built its schemas, and zod's `new Function` probe
              // would trip the app's Content-Security-Policy.
              name: "zod",
              test: /\/node_modules\/zod\/|\/src\/client\/zod-config\.ts$/u,
            },
          ],
        },
      },
    },
  },
});
