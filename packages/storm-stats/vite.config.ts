import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { PUBLIC_SITE_SECTIONS } from "./src/client/sections.ts";
import { EVENTS_TAB, STATS_SECTIONS } from "./src/next/frame/sections.ts";
import { renderStatsChrome } from "./src/rendering/stats-chrome.ts";
import { keepsCurrentClient } from "./src/shared/next/pages.ts";

const CURRENT_CLIENT_MODE = "current";

/**
 * Two pages share one origin: index.html is the current client and next.html
 * the redesigned one.
 */
function stormChrome(): Plugin {
  return {
    name: "storm-stats-chrome",
    transformIndexHtml: {
      order: "pre",
      handler: (html, { path }) =>
        path.endsWith("/next.html")
          ? renderStatsChrome(html, new Date(), {
              sections: STATS_SECTIONS,
              tabs: [EVENTS_TAB],
            })
          : renderStatsChrome(html, new Date(), {
              sections: PUBLIC_SITE_SECTIONS,
            }),
    },
    // The dev server answers page addresses as the staff listener does.
    configureServer(server) {
      server.middlewares.use((request, _response, next) => {
        const { pathname } = new URL(request.url ?? "/", "http://localhost");
        if (
          server.config.mode !== CURRENT_CLIENT_MODE &&
          request.headers.accept?.includes("text/html") === true &&
          !keepsCurrentClient(pathname)
        )
          request.url = "/next.html";
        next();
      });
    },
  };
}

export default defineConfig({
  plugins: [stormChrome(), react()],
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    sourcemap: true,
    // Browsers with light-dark(): for older ones the build rewrites it into unset variables.
    cssTarget: ["chrome123", "edge123", "firefox120", "safari17.5", "ios17.5"],
    rolldownOptions: { input: ["index.html", "next.html"] },
  },
  server: {
    host: "127.0.0.1",
    port: 7423,
    strictPort: true,
    proxy: {
      "/healthz": "http://127.0.0.1:7420",
      "/readyz": "http://127.0.0.1:7420",
      "/api": "http://127.0.0.1:7421",
    },
  },
});
