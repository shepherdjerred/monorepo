import type { Plugin } from "vite";
import { describe, expect, test } from "vitest";
import { createConsoleViteConfig } from "./vite-config.ts";

describe("createConsoleViteConfig", () => {
  test("returns default console build, plugin, and loopback server config", () => {
    const config = createConsoleViteConfig({ port: 7409 });

    expect(config.plugins).toHaveLength(1);
    expect(config.build).toEqual({
      outDir: "dist/client",
      emptyOutDir: true,
      sourcemap: true,
    });
    expect(config.server).toEqual({
      host: "127.0.0.1",
      port: 7409,
      strictPort: true,
    });
    expect(config.resolve).toBeUndefined();
    expect(config.root).toBeUndefined();
    expect(config.base).toBeUndefined();
  });

  test("builds proxy entries from apiPort and proxyRoutes", () => {
    const config = createConsoleViteConfig({
      port: 7461,
      apiPort: 7460,
      proxyRoutes: ["/healthz", "/trpc"],
    });

    expect(config.server?.proxy).toEqual({
      "/healthz": "http://127.0.0.1:7460",
      "/trpc": "http://127.0.0.1:7460",
    });
  });

  test("merges explicit proxy entries over proxyRoutes and respects apiTarget", () => {
    const config = createConsoleViteConfig({
      port: 7342,
      apiTarget: "http://127.0.0.1:7341",
      proxyRoutes: ["/api", "/trpc"],
      proxy: {
        "/ws": { target: "ws://127.0.0.1:7341", ws: true },
      },
    });

    expect(config.server?.proxy).toEqual({
      "/api": "http://127.0.0.1:7341",
      "/trpc": "http://127.0.0.1:7341",
      "/ws": { target: "ws://127.0.0.1:7341", ws: true },
    });
  });

  test("throws when proxyRoutes is set without apiPort or apiTarget", () => {
    expect(() =>
      createConsoleViteConfig({
        port: 7400,
        proxyRoutes: ["/trpc"],
      }),
    ).toThrow("proxyRoutes requires apiPort or apiTarget");
  });

  test("supports custom plugins, aliases, dedupe, outDir, root, base, define, worker, and build overrides", () => {
    const customPlugin: Plugin = { name: "test-custom-plugin" };
    const config = createConsoleViteConfig({
      root: "client",
      base: "/console/",
      outDir: "dist/custom",
      port: 7441,
      strictPort: false,
      plugins: [customPlugin],
      alias: { "#client": "/src/client" },
      dedupe: ["katex", "react-router"],
      define: { __APP_VERSION__: JSON.stringify("1.0.0") },
      worker: { format: "es" },
      build: {
        sourcemap: false,
        assetsInlineLimit: 0,
      },
    });

    expect(config.root).toBe("client");
    expect(config.base).toBe("/console/");
    expect(config.plugins).toHaveLength(2);
    expect(config.plugins?.[1]).toBe(customPlugin);
    expect(config.resolve).toEqual({
      alias: { "#client": "/src/client" },
      dedupe: ["katex", "react-router"],
    });
    expect(config.define).toEqual({
      __APP_VERSION__: JSON.stringify("1.0.0"),
    });
    expect(config.worker).toEqual({ format: "es" });
    expect(config.build).toEqual({
      outDir: "dist/custom",
      emptyOutDir: true,
      sourcemap: false,
      assetsInlineLimit: 0,
    });
    expect(config.server).toEqual({
      host: "127.0.0.1",
      port: 7441,
      strictPort: false,
    });
  });
});
