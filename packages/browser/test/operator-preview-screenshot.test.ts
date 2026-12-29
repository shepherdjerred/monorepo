import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { TRPCError } from "@trpc/server";
import type { Browser, BrowserContext, Locator, Page } from "patchright-core";
import sharp from "sharp";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { ScopeNameSchema, type ScreenshotInput } from "#contract/schemas.ts";
import { BrowserManager } from "#core/manager.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import { BrowserPolicyError } from "#security/policy.ts";
import { browserRouter } from "#server/trpc.ts";

function fakeOf<T>(value: Partial<T>): T {
  return z.custom<T>(() => true).parse(value);
}

function createFakePage(pngBuffer: Buffer): Page {
  return fakeOf<Page>({
    url: () => "https://login.example.com/2fa",
    title: () => Promise.resolve("Two-Factor Verification"),
    on: vi.fn(),
    video: () => null,
    screenshot: vi.fn(() => Promise.resolve(pngBuffer)),
    close: vi.fn(() => Promise.resolve()),
  });
}

function createFakeContext(pngBuffer: Buffer): BrowserContext {
  const pages: Page[] = [];
  return fakeOf<BrowserContext>({
    on: vi.fn(),
    newPage: vi.fn(() => {
      const page = createFakePage(pngBuffer);
      pages.push(page);
      return Promise.resolve(page);
    }),
    pages: () => pages,
    newCDPSession: vi.fn(() =>
      Promise.reject(new Error("no cdp in unit test")),
    ),
    close: vi.fn(() => Promise.resolve()),
  });
}

function createStubAdapter(pngBuffer: Buffer): BrowserEngineAdapter {
  const browser = fakeOf<Browser>({
    isConnected: () => true,
    on: vi.fn(),
    close: vi.fn(() => Promise.resolve()),
  });
  return {
    kind: "chromium",
    supportsExtensions: true,
    supportsNetworkIntercept: true,
    supportsStealth: true,
    detectBinary: () =>
      Promise.resolve({
        executablePath: "/usr/bin/chrome",
        version: "158.0.0.0",
      }),
    launchSharedBrowser: () => Promise.resolve(browser),
    createIsolatedContext: () => Promise.resolve(createFakeContext(pngBuffer)),
    launchPersistentContext: () =>
      Promise.resolve(createFakeContext(pngBuffer)),
    resolveLocator: () => fakeOf<Locator>({}),
  };
}

async function withLockedManager(
  run: (ctx: {
    readonly manager: BrowserManager;
    readonly tabId: string;
    readonly pngBuffer: Buffer;
  }) => Promise<void>,
): Promise<void> {
  const tmp = await mkdtemp(path.join(os.tmpdir(), "browser-preview-shot-"));
  try {
    const pngBuffer = await sharp({
      create: {
        width: 4,
        height: 3,
        channels: 4,
        background: { r: 24, g: 120, b: 220, alpha: 1 },
      },
    })
      .png()
      .toBuffer();

    const manager = new BrowserManager({
      host: "workstation-test",
      hostKind: "workstation",
      profilesDir: path.join(tmp, "profiles"),
      extensionsDir: path.join(tmp, "extensions"),
      browsersDir: path.join(tmp, "browsers"),
      recordingsDir: path.join(tmp, "recordings"),
      reportsDir: path.join(tmp, "reports"),
      adapter: createStubAdapter(pngBuffer),
    });
    await manager.init();

    const session = await manager.createSession("local", {
      engine: "chromium",
      extensions: false,
      headed: false,
      humanize: false,
      recordVideo: false,
    });
    const tab = await manager.openTab("local", {
      sessionId: session.id,
      waitUntil: "domcontentloaded",
      timeoutMs: 5000,
    });
    const managedSession = manager.pool.sessions.get(session.id);
    if (managedSession === undefined) {
      throw new Error("Expected created session in pool");
    }
    managedSession.secretState.secretLocked = true;

    await run({ manager, tabId: tab.id, pngBuffer });
    await manager.shutdown();
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
}

function shotInput(tabId: string): ScreenshotInput {
  return {
    tabId,
    fullPage: false,
    format: "png",
    timeoutMs: 5000,
  };
}

describe("operatorPreviewScreenshot during secretLocked sign-in", () => {
  it("succeeds on local scope when secretLocked is true", async () => {
    await withLockedManager(async ({ manager, tabId, pngBuffer }) => {
      const direct = await manager.operatorPreviewScreenshot(
        "local",
        shotInput(tabId),
      );
      expect(direct).toEqual({
        tabId,
        format: "png",
        width: 4,
        height: 3,
        dataBase64: pngBuffer.toString("base64"),
      });

      const localCaller = browserRouter.createCaller({
        manager,
        scope: "local",
      });
      const viaTrpc = await localCaller.tabs.operatorPreviewScreenshot(
        shotInput(tabId),
      );
      expect(viaTrpc).toEqual(direct);
    });
  });

  it("throws FORBIDDEN on every non-local scope (including the tab's own scope)", async () => {
    await withLockedManager(async ({ manager, tabId }) => {
      const nonLocalScopes = ScopeNameSchema.options.filter(
        (scope) => scope !== "local",
      );
      expect(nonLocalScopes.length).toBeGreaterThan(0);

      for (const scope of nonLocalScopes) {
        await expect(
          manager.operatorPreviewScreenshot(scope, shotInput(tabId)),
        ).rejects.toMatchObject({
          name: "BrowserPolicyError",
          code: "FORBIDDEN",
        });

        const caller = browserRouter.createCaller({ manager, scope });
        await expect(
          caller.tabs.operatorPreviewScreenshot(shotInput(tabId)),
        ).rejects.toSatisfy(
          (err: unknown) =>
            err instanceof TRPCError && err.code === "FORBIDDEN",
        );
      }

      // Even for a tab owned by a non-local scope (and unlocked), non-local scopes stay FORBIDDEN.
      const temporalSession = await manager.createSession("temporal", {
        engine: "chromium",
        extensions: false,
        headed: false,
        humanize: false,
        recordVideo: false,
      });
      const temporalTab = await manager.openTab("temporal", {
        sessionId: temporalSession.id,
        waitUntil: "domcontentloaded",
        timeoutMs: 5000,
      });
      await expect(
        manager.operatorPreviewScreenshot(
          "temporal",
          shotInput(temporalTab.id),
        ),
      ).rejects.toSatisfy(
        (err: unknown) =>
          err instanceof BrowserPolicyError && err.code === "FORBIDDEN",
      );
    });
  });

  it("keeps tabs.screenshot strictly blocked with FORBIDDEN when secretLocked is true", async () => {
    await withLockedManager(async ({ manager, tabId }) => {
      expect(() => manager.screenshot("local", shotInput(tabId))).toThrow(
        BrowserPolicyError,
      );
      try {
        await manager.screenshot("local", shotInput(tabId));
        expect.unreachable("Expected screenshot to throw BrowserPolicyError");
      } catch (error: unknown) {
        expect(error).toBeInstanceOf(BrowserPolicyError);
        if (error instanceof BrowserPolicyError) {
          expect(error.code).toBe("FORBIDDEN");
        }
      }

      const localCaller = browserRouter.createCaller({
        manager,
        scope: "local",
      });
      await expect(
        localCaller.tabs.screenshot(shotInput(tabId)),
      ).rejects.toSatisfy(
        (err: unknown) => err instanceof TRPCError && err.code === "FORBIDDEN",
      );
    });
  });
});
