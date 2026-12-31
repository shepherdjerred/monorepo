import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { PUBLIC_SITE_SECTIONS } from "./src/client/sections.ts";
import { renderStatsChrome } from "./src/rendering/stats-chrome.ts";

function stormChrome(): Plugin {
  return {
    name: "storm-stats-chrome",
    transformIndexHtml: {
      order: "pre",
      handler: (html) =>
        renderStatsChrome(html, new Date(), PUBLIC_SITE_SECTIONS),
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
