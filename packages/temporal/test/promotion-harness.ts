import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import {
  createBearerScopeResolver,
  createBrowserApp,
} from "@shepherdjerred/browser/app";
import { BrowserManager } from "@shepherdjerred/browser/manager";
import { PromotionBrowser } from "#activities/promotion/browser.ts";
import type { PromotionBrowserOptions } from "#activities/promotion/access/browser-profile.ts";
import { promotionTarget } from "#activities/promotion/manifest.ts";
import type { PromotionTarget } from "#shared/promotion/model.ts";
import { promotionFixturePage } from "./promotion-pages.ts";

const TOKEN = "fixture-browser-token";

export type ServiceCall = { method: string; path: string; status: number };

/** Promotion starts every profile with extensions, so there must be one. */
async function installFixtureExtension(directory: string): Promise<string> {
  const extension = path.join(directory, "extensions", "fixture");
  await mkdir(extension, { recursive: true });
  await writeFile(
    path.join(extension, "manifest.json"),
    JSON.stringify({ manifest_version: 3, name: "Fixture", version: "1.0" }),
  );
  const manifest = path.join(directory, "extensions.json");
  await writeFile(
    manifest,
    JSON.stringify({
      extensions: [
        {
          id: "fixture",
          version: "1.0",
          url: "https://fixture.example/extension.zip",
          sha256: "0".repeat(64),
          manifestSubdir: ".",
          patch: "none",
        },
      ],
    }),
  );
  return manifest;
}

/**
 * The real browser service on a real port, with real Chromium. Every page
 * comes from `promotion-pages.ts`: the harness takes over the network of each
 * browser after it starts and before the client can open a tab in it.
 */
export async function startPromotionService() {
  const directory = await mkdtemp(path.join(os.tmpdir(), "storm-promotion-"));
  const extensionsManifestPath = await installFixtureExtension(directory);
  const manager = new BrowserManager({
    hostKind: "cluster",
    profilesDir: path.join(directory, "profiles"),
    extensionsDir: path.join(directory, "extensions"),
    extensionsManifestPath,
    browsersDir: path.join(directory, "browsers"),
    recordingsDir: path.join(directory, "recordings"),
    reportsDir: path.join(directory, "reports"),
  });
  await manager.init();
  const app = createBrowserApp({
    manager,
    resolveScope: createBearerScopeResolver(new Map([[TOKEN, "temporal"]])),
  });
  const calls: ServiceCall[] = [];
  const routed = new WeakSet<object>();
  /** Answers one request in the service's place, after it was served. */
  const hooks: {
    afterCall: ((call: ServiceCall) => Response | undefined) | null;
  } = { afterCall: null };

  const serveFixturePages = async () => {
    for (const { context } of manager.pool.sessions.values()) {
      if (routed.has(context)) continue;
      routed.add(context);
      await context.route("**/*", async (route) => {
        await route.fulfill(promotionFixturePage(route.request().url()));
      });
    }
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 60,
    fetch: async (request) => {
      const response = await app.fetch(request);
      const pathname = new URL(request.url).pathname;
      if (pathname.endsWith("/start")) await serveFixturePages();
      const call = {
        method: request.method,
        path: pathname,
        status: response.status,
      };
      calls.push(call);
      return hooks.afterCall?.(call) ?? response;
    },
  });
  return {
    calls,
    hooks,
    connection: { baseUrl: server.url.origin, token: TOKEN },
    profile: async (name: string) => {
      const response = await fetch(`${server.url.origin}/v1/profiles/${name}`, {
        headers: { authorization: `Bearer ${TOKEN}` },
      });
      await response.arrayBuffer();
      return response.status;
    },
    openTabs: () => manager.listTabs("temporal"),
    stop: async () => {
      await server.stop(true);
      await manager.shutdown();
      await rm(directory, { recursive: true, force: true });
    },
  };
}

export type PromotionService = Awaited<
  ReturnType<typeof startPromotionService>
>;

/** Runs `check` with promotion's own client, and always closes it. */
export async function withPromotionBrowser(
  service: PromotionService,
  options: Partial<PromotionBrowserOptions> & { targetId?: string },
  check: (browser: PromotionBrowser, target: PromotionTarget) => Promise<void>,
): Promise<void> {
  const { targetId = "pmc", ...rest } = options;
  const target = promotionTarget(targetId);
  const browser = new PromotionBrowser(target, service.connection, {
    signal: AbortSignal.timeout(60_000),
    ...rest,
  });
  try {
    await check(browser, target);
  } finally {
    await browser.close();
  }
}
