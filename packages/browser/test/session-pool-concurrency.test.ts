import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Browser, BrowserContext, Locator } from "patchright-core";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { CreateSessionInputSchema } from "#contract/schemas.ts";
import { BrowserEnvironment } from "#core/doctor.ts";
import { SessionPool } from "#core/session-pool.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";

function fakeOf<T>(value: Partial<T>): T {
  return z.custom<T>(() => true).parse(value);
}

function createFakeContext(): BrowserContext {
  return fakeOf<BrowserContext>({
    on: vi.fn(),
    close: vi.fn(() => Promise.resolve()),
  });
}

function createFakeBrowser(): Browser {
  return fakeOf<Browser>({
    isConnected: () => true,
    on: vi.fn(),
    close: vi.fn(() => Promise.resolve()),
  });
}

function createStubAdapter(overrides?: {
  onCreateContext?: () => Promise<BrowserContext>;
  onLaunchPersistent?: () => Promise<BrowserContext>;
}): BrowserEngineAdapter {
  const browser = createFakeBrowser();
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
    createIsolatedContext: () =>
      overrides?.onCreateContext === undefined
        ? Promise.resolve(createFakeContext())
        : overrides.onCreateContext(),
    launchPersistentContext: () =>
      overrides?.onLaunchPersistent === undefined
        ? Promise.resolve(createFakeContext())
        : overrides.onLaunchPersistent(),
    resolveLocator: () => fakeOf<Locator>({}),
  };
}

function createTestPool(
  tmp: string,
  adapter: BrowserEngineAdapter,
  caps: { ephemeral: number; persistent: number },
): SessionPool {
  return new SessionPool({
    adapter,
    profilesDir: path.join(tmp, "profiles"),
    recordingsDir: path.join(tmp, "recordings"),
    maxEphemeralContexts: caps.ephemeral,
    maxPersistentBrowsers: caps.persistent,
    useXvfbForStealth: false,
    getBinaryPath: () => Promise.resolve("/usr/bin/chrome"),
    getExtensionDirs: () => Promise.resolve({ dirs: [], ids: [] }),
    recordEvent: vi.fn(),
    touch: vi.fn(),
    tabs: new Map(),
  });
}

describe("BrowserEnvironment extension validation", () => {
  it("throws when requested extensions are missing and picks them up after setup", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "browser-ext-val-"));
    try {
      const extDir = path.join(tmp, "extensions");
      const manifestPath = path.join(tmp, "extensions.json");
      await writeFile(
        manifestPath,
        JSON.stringify({
          extensions: [
            {
              id: "ublock-origin-lite",
              version: "1.0.0",
              url: "https://example.invalid/ubol.zip",
              sha256: "a".repeat(64),
              manifestSubdir: ".",
              patch: "none",
            },
          ],
        }),
      );
      const env = new BrowserEnvironment(
        createStubAdapter(),
        path.join(tmp, "browsers"),
        extDir,
        manifestPath,
      );
      await env.refresh();
      await expect(env.resolveExtensionDirs(true)).rejects.toThrow(
        "Requested browser extensions are not installed (ublock-origin-lite)",
      );

      const installedDir = path.join(extDir, "ublock-origin-lite");
      await mkdir(installedDir, { recursive: true });
      await writeFile(
        path.join(installedDir, "manifest.json"),
        JSON.stringify({ manifest_version: 3, name: "uBOL", version: "1.0.0" }),
      );

      const resolved = await env.resolveExtensionDirs(true);
      expect(resolved.ids).toEqual(["ublock-origin-lite"]);
      expect(resolved.dirs).toEqual([installedDir]);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

describe("SessionPool concurrency guards", () => {
  it("reserves ephemeral capacity before awaiting launch and releases on failure", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "browser-pool-cap-"));
    try {
      const gate = Promise.withResolvers<BrowserContext>();
      let calls = 0;
      const pool = createTestPool(
        tmp,
        createStubAdapter({
          onCreateContext: () => {
            calls += 1;
            return calls === 1
              ? gate.promise
              : Promise.resolve(createFakeContext());
          },
        }),
        { ephemeral: 1, persistent: 1 },
      );

      const first = pool.createSession("local", {
        engine: "chromium",
        extensions: false,
        headed: false,
        humanize: false,
        recordVideo: false,
      });
      await expect(
        pool.createSession("local", {
          engine: "chromium",
          extensions: false,
          headed: false,
          humanize: false,
          recordVideo: false,
        }),
      ).rejects.toThrow("Ephemeral context cap (1) reached");

      gate.reject(new Error("boom"));
      await expect(first).rejects.toThrow("boom");

      const retry = await pool.createSession("local", {
        engine: "chromium",
        extensions: false,
        headed: false,
        humanize: false,
        recordVideo: false,
      });
      expect(retry.id).toMatch(/^ses_/u);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });

  it("coalesces concurrent starts of the same persistent profile", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "browser-pool-prof-"));
    try {
      const gate = Promise.withResolvers<BrowserContext>();
      let launchCount = 0;
      const pool = createTestPool(
        tmp,
        createStubAdapter({
          onLaunchPersistent: () => {
            launchCount += 1;
            return gate.promise;
          },
        }),
        { ephemeral: 4, persistent: 2 },
      );

      const p1 = pool.startProfile("local", {
        name: "shared-prof",
        headed: false,
        humanize: false,
        extensions: false,
      });
      const p2 = pool.startProfile("local", {
        name: "shared-prof",
        headed: false,
        humanize: false,
        extensions: false,
      });
      gate.resolve(createFakeContext());
      const [s1, s2] = await Promise.all([p1, p2]);
      expect(launchCount).toBe(1);
      expect(s1.id).toBe(s2.id);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});

describe("Hub operator profile start", () => {
  it("starts a profile its allowed consumer can use, without browsing", async () => {
    const tmp = await mkdtemp(path.join(os.tmpdir(), "browser-hub-start-"));
    try {
      const pool = createTestPool(tmp, createStubAdapter(), {
        ephemeral: 1,
        persistent: 1,
      });
      const started = await pool.startProfile("hub", {
        name: "storm-promotion-reddit",
        headed: false,
        humanize: true,
        extensions: false,
      });
      expect(started.profileName).toBe("storm-promotion-reddit");
      await expect(
        pool.createSession(
          "hub",
          CreateSessionInputSchema.parse({
            profileName: "storm-promotion-reddit",
          }),
        ),
      ).rejects.toThrow('not permitted to use capability "browse"');
      await expect(pool.revokeSession("streambot", started.id)).rejects.toThrow(
        'cannot access profile "storm-promotion-reddit"',
      );
      await expect(pool.revokeSession("temporal", started.id)).resolves.toBe(
        true,
      );
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  });
});
