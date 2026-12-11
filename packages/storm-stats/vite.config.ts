import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { renderStatsChrome } from "./src/rendering/stats-chrome.ts";

function stormChrome(): Plugin {
  return {
    name: "storm-stats-chrome",
    transformIndexHtml: {
      order: "pre",
      handler: (html) => renderStatsChrome(html, new Date()),
    },
  };
}

export default defineConfig({
  plugins: [stormChrome(), react()],
  build: { outDir: "dist/client", emptyOutDir: true, sourcemap: true },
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
