import { cp, mkdir, readdir, readFile } from "node:fs/promises";
import path from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig, loadEnv, type Plugin } from "vite";

const stormThemeAssetsDir = path.resolve(
  import.meta.dirname,
  "../storm-theme/assets",
);

async function copyStormAssets(outDir: string): Promise<void> {
  const stormOutDir = path.join(outDir, "storm");
  const brandOutDir = path.join(stormOutDir, "brand");
  const logosOutDir = path.join(stormOutDir, "logos");

  await mkdir(brandOutDir, { recursive: true });
  await mkdir(logosOutDir, { recursive: true });

  await cp(
    path.join(stormThemeAssetsDir, "brand", "mark.svg"),
    path.join(brandOutDir, "mark.svg"),
  );
  await cp(
    path.join(stormThemeAssetsDir, "brand", "favicon.svg"),
    path.join(brandOutDir, "favicon.svg"),
  );

  const logoFiles = await readdir(path.join(stormThemeAssetsDir, "logos"));
  await Promise.all(
    logoFiles
      .filter((file) => file.endsWith(".svg"))
      .map((file) =>
        cp(
          path.join(stormThemeAssetsDir, "logos", file),
          path.join(logosOutDir, file),
        ),
      ),
  );
}

function stormAssetsPlugin(): Plugin {
  let resolvedOutDir = path.resolve(import.meta.dirname, "dist");

  return {
    name: "storm-livemap-theme-assets",
    configResolved(config) {
      resolvedOutDir = path.resolve(config.root, config.build.outDir);
    },
    configureServer(server) {
      server.middlewares.use("/storm", (req, res, next) => {
        const reqPath = (req.url ?? "/").split("?", 1)[0] ?? "/";
        const normalized = path.normalize(reqPath).replace(/^[/\\]+/, "");
        const candidate = path.resolve(stormThemeAssetsDir, normalized);
        if (!candidate.startsWith(stormThemeAssetsDir)) {
          res.statusCode = 403;
          res.end("Forbidden");
          return;
        }
        void (async () => {
          try {
            const content = await readFile(candidate);
            if (candidate.endsWith(".svg")) {
              res.setHeader("Content-Type", "image/svg+xml; charset=utf-8");
            } else if (candidate.endsWith(".png")) {
              res.setHeader("Content-Type", "image/png");
            } else if (candidate.endsWith(".jpg")) {
              res.setHeader("Content-Type", "image/jpeg");
            }
            res.setHeader("Cache-Control", "no-cache");
            res.end(content);
          } catch {
            next();
          }
        })();
      });
    },
    async closeBundle() {
      await copyStormAssets(resolvedOutDir);
    },
  };
}

export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, import.meta.dirname, "");
  const upstream = env["LIVEMAP_UPSTREAM"] ?? "https://bluemap.ts-mc.net";
  const port = Number(env["PORT"] ?? "7429");

  return {
    base: "./",
    plugins: [react(), stormAssetsPlugin()],
    resolve: {
      alias: {
        "#src": path.resolve(import.meta.dirname, "src"),
      },
    },
    build: {
      outDir: "dist",
      emptyOutDir: true,
      sourcemap: true,
      rolldownOptions: {
        output: {
          entryFileNames: "assets/storm-livemap-[hash].js",
          chunkFileNames: "assets/storm-livemap-[name]-[hash].js",
          assetFileNames: (assetInfo) => {
            const name = assetInfo.names[0] ?? "";
            return name.endsWith(".css")
              ? "assets/storm-livemap-[hash][extname]"
              : "assets/storm-livemap-[name]-[hash][extname]";
          },
        },
      },
    },
    server: {
      host: "127.0.0.1",
      port,
      strictPort: true,
      proxy: {
        "/settings.json": {
          target: upstream,
          changeOrigin: true,
        },
        "/maps": {
          target: upstream,
          changeOrigin: true,
        },
        "^/livemap-lang-": {
          target: upstream,
          changeOrigin: true,
        },
      },
    },
  };
});
