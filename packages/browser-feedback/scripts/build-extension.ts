import { rm, watch } from "node:fs/promises";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { build as viteBuild } from "vite";
import packageJson from "#pkg" with { type: "json" };
import { buildManifest } from "#manifest.ts";
import { generateExtensionIcons } from "./generate-icons.ts";

const PACKAGE_ROOT = path.resolve(import.meta.dir, "..");
const DIST_DIR = path.join(PACKAGE_ROOT, "dist");

const IIFE_ENTRIES = [
  {
    name: "BrowserFeedbackPageHook",
    entry: path.join(PACKAGE_ROOT, "src/capture/page-hook.ts"),
    fileName: "page-hook.js",
  },
  {
    name: "BrowserFeedbackContentBootstrap",
    entry: path.join(PACKAGE_ROOT, "src/capture/content-bootstrap.ts"),
    fileName: "content-bootstrap.js",
  },
  {
    name: "BrowserFeedbackOverlay",
    entry: path.join(PACKAGE_ROOT, "src/overlay/index.tsx"),
    fileName: "overlay.js",
  },
] as const;

export async function buildExtension(): Promise<void> {
  await rm(DIST_DIR, { recursive: true, force: true });

  await viteBuild({
    root: PACKAGE_ROOT,
    configFile: false,
    logLevel: "warn",
    plugins: [react()],
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
    },
    build: {
      outDir: DIST_DIR,
      emptyOutDir: true,
      minify: false,
      sourcemap: false,
      target: "esnext",
      rolldownOptions: {
        input: {
          popup: path.join(PACKAGE_ROOT, "popup.html"),
          options: path.join(PACKAGE_ROOT, "options.html"),
          background: path.join(PACKAGE_ROOT, "src/background/index.ts"),
        },
        output: {
          entryFileNames: (chunk) =>
            chunk.name === "background"
              ? "background.js"
              : "assets/[name]-[hash].js",
          chunkFileNames: "assets/[name]-[hash].js",
          assetFileNames: "assets/[name]-[hash][extname]",
        },
      },
    },
  });

  for (const target of IIFE_ENTRIES) {
    await viteBuild({
      root: PACKAGE_ROOT,
      configFile: false,
      logLevel: "warn",
      plugins: [react()],
      define: {
        "process.env.NODE_ENV": JSON.stringify("production"),
      },
      build: {
        outDir: DIST_DIR,
        emptyOutDir: false,
        minify: false,
        sourcemap: false,
        target: "esnext",
        lib: {
          entry: target.entry,
          name: target.name,
          formats: ["iife"],
          fileName: () => target.fileName,
        },
        rolldownOptions: {
          output: {
            extend: false,
          },
        },
      },
    });
  }

  await generateExtensionIcons(DIST_DIR);
  const manifest = buildManifest(packageJson.version);
  await Bun.write(
    path.join(DIST_DIR, "manifest.json"),
    `${JSON.stringify(manifest, null, 2)}\n`,
  );
}

async function runWatchLoop(): Promise<void> {
  process.stdout.write("Watching src/ for extension changes…\n");
  const watcher = watch(path.join(PACKAGE_ROOT, "src"), { recursive: true });
  for await (const _event of watcher) {
    await Bun.sleep(200);
    try {
      await buildExtension();
      process.stdout.write(`[watch] Rebuilt extension -> ${DIST_DIR}\n`);
    } catch (error: unknown) {
      console.error("[watch] Build failed:", error);
    }
  }
}

if (import.meta.main) {
  const watchMode = Bun.argv.includes("--watch");
  await buildExtension();
  process.stdout.write(
    `Built extension v${packageJson.version} -> ${DIST_DIR}\n`,
  );
  if (watchMode) {
    await runWatchLoop();
  }
}
