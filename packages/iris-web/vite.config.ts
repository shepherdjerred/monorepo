import { createHash } from "node:crypto";
import { env } from "node:process";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import { renderIrisServiceWorker } from "./src/sync/iris-sw-source.ts";

const daemonOrigin = env["IRIS_DAEMON_ORIGIN"] ?? "http://127.0.0.1:8443";
const tailnetHosts = [".ts.net"];

const MAX_LAZY_PRECACHE_BYTES = 500_000;

function shouldPrecacheBundleItem(
  key: string,
  item: { readonly type: string } | undefined,
): boolean {
  if (item === undefined) return false;
  if (item.type === "chunk" && "isEntry" in item && "code" in item) {
    if (item.isEntry === true) return true;
    const code = typeof item.code === "string" ? item.code : "";
    return (
      !key.includes("shiki") &&
      Buffer.byteLength(code) <= MAX_LAZY_PRECACHE_BYTES
    );
  }
  if (item.type !== "asset") return false;
  return (
    key.endsWith(".css") || (key.endsWith(".woff2") && !key.includes("KaTeX_"))
  );
}

function selectPrecacheAssets(
  bundle: Readonly<Record<string, { readonly type: string }>>,
  assetKeys: readonly string[],
): string[] {
  return assetKeys
    .filter((key) => shouldPrecacheBundleItem(key, bundle[key]))
    .map((key) => `/${key}`);
}

function irisServiceWorkerPlugin(): Plugin {
  return {
    name: "iris-service-worker",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_output, bundle) {
        const html = bundle["index.html"];
        const hasher = createHash("sha256");
        if (html?.type === "asset") hasher.update(html.source);
        const assetKeys = Object.keys(bundle)
          .filter((p) => p.startsWith("assets/") && !p.endsWith(".map"))
          .toSorted();
        hasher.update(assetKeys.join("\n"));
        const version = hasher.digest("hex").slice(0, 12);
        const precacheAssets = selectPrecacheAssets(bundle, assetKeys);
        this.emitFile({
          type: "asset",
          fileName: "iris-sw.js",
          source: renderIrisServiceWorker(version, precacheAssets),
        });
      },
    },
  };
}

export default defineConfig({
  plugins: [react(), irisServiceWorkerPlugin()],
  build: {
    outDir: "dist",
    emptyOutDir: true,
    sourcemap: true,
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            {
              name: "shiki",
              test: /@shikijs/u,
            },
            {
              name: "uplot",
              test: /uplot/u,
            },
          ],
        },
      },
    },
  },
  server: {
    host: "127.0.0.1",
    port: 4189,
    strictPort: true,
    allowedHosts: tailnetHosts,
    proxy: {
      "/trpc": daemonOrigin,
      "/api": daemonOrigin,
      "/healthz": daemonOrigin,
    },
  },
  preview: {
    host: "127.0.0.1",
    port: 4189,
    strictPort: true,
    allowedHosts: tailnetHosts,
    proxy: {
      "/trpc": daemonOrigin,
      "/api": daemonOrigin,
      "/healthz": daemonOrigin,
    },
  },
});
