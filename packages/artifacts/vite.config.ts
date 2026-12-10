import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * The app host serves `dist/client` (see `src/server/`). In development the
 * Vite server proxies the API to a running service on 7440.
 */
export default defineConfig({
  plugins: [react()],
  build: {
    outDir: "dist/client",
    emptyOutDir: true,
    sourcemap: true,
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
  worker: { format: "es" },
  server: {
    host: "127.0.0.1",
    port: 7441,
    strictPort: true,
    proxy: Object.fromEntries(
      ["/trpc", "/api", "/agent"].map((route) => [
        route,
        "http://127.0.0.1:7440",
      ]),
    ),
  },
});
