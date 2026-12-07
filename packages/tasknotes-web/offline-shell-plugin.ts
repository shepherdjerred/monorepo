import { createHash } from "node:crypto";
import type { Plugin } from "vite";
import {
  PUBLIC_SHELL_ASSETS,
  workerSource,
} from "./src/app/offline-shell-worker.ts";

export function offlineShellPlugin(): Plugin {
  return {
    name: "facet-offline-shell",
    apply: "build",
    enforce: "post",
    generateBundle: {
      order: "post",
      handler(_output, bundle) {
        const html = bundle["index.html"];
        if (html?.type !== "asset")
          throw new Error("Facet offline shell requires index.html.");
        const assets = Object.keys(bundle)
          .filter(
            (path) => path.startsWith("assets/") && !path.endsWith(".map"),
          )
          .sort();
        const shell = [
          "/",
          ...PUBLIC_SHELL_ASSETS,
          ...assets.map((path) => "/" + path),
        ];
        const hash = createHash("sha256")
          .update(html.source)
          .update(shell.join("\n"));
        const version = hash.digest("hex").slice(0, 14);
        this.emitFile({
          type: "asset",
          fileName: "facet-sw.js",
          source: workerSource(version, shell),
        });
      },
    },
  };
}
