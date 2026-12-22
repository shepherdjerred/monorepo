import { mkdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Browser, BrowserContext } from "patchright-core";
import type { CreateSessionInput, SessionInfo } from "#contract/schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import { BrowserPolicyError } from "#security/policy.ts";
import type { ManagedSession } from "./types.ts";

export function formatSessionInfo(s: ManagedSession): SessionInfo {
  return {
    id: s.id,
    agentId: s.agentId,
    worktree: s.worktree,
    scope: s.scope,
    engine: s.engine,
    mode: s.mode,
    profileName: s.profileName,
    headed: s.headed,
    extensionsLoaded: [...s.extensionsLoaded],
    tabIds: [...s.tabIds],
    createdAt: s.createdAt,
    lastActiveAt: new Date(s.lastActiveAt).toISOString(),
    expiresAt: new Date(s.lastActiveAt + s.ttlMs).toISOString(),
  };
}

export type LaunchedContextResult = {
  readonly context: BrowserContext;
  readonly mode: "ephemeral-pool" | "persistent-profile";
  readonly tempProfileDir: string | null;
  readonly extensionsLoaded: string[];
};

export async function launchEphemeralContext(options: {
  readonly sessionId: string;
  readonly input: CreateSessionInput;
  readonly recordVideoDir: string | undefined;
  readonly adapter: BrowserEngineAdapter;
  readonly useXvfbForStealth: boolean;
  readonly maxEphemeralContexts: number;
  readonly maxPersistentBrowsers: number;
  readonly countByMode: (
    mode: "ephemeral-pool" | "persistent-profile",
  ) => number;
  readonly ensureSharedBrowser: () => Promise<Browser>;
  readonly getBinaryPath: () => Promise<string | null>;
  readonly getExtensionDirs: (want: boolean) => Promise<{
    readonly dirs: string[];
    readonly ids: string[];
  }>;
}): Promise<LaunchedContextResult> {
  const { input } = options;
  if (input.extensions || input.headed) {
    if (
      options.countByMode("persistent-profile") >= options.maxPersistentBrowsers
    ) {
      throw new BrowserPolicyError(
        "FORBIDDEN",
        `Persistent browser cap (${String(options.maxPersistentBrowsers)}) reached`,
      );
    }
    const [binaryPath, ext] = await Promise.all([
      options.getBinaryPath(),
      options.getExtensionDirs(input.extensions),
    ]);
    const tempProfileDir = path.join(
      os.tmpdir(),
      `toolkit-browser-${options.sessionId}`,
    );
    await mkdir(tempProfileDir, { recursive: true });
    const context = await options.adapter.launchPersistentContext({
      profileDir: tempProfileDir,
      ...(binaryPath === null ? {} : { executablePath: binaryPath }),
      headless: !input.headed,
      useXvfb: !input.headed && options.useXvfbForStealth,
      extensionDirs: ext.dirs,
      viewport: input.viewport,
      colorScheme: input.colorScheme,
      recordVideoDir: options.recordVideoDir,
    });
    return {
      context,
      mode: "persistent-profile",
      tempProfileDir,
      extensionsLoaded: ext.ids,
    };
  }

  if (options.countByMode("ephemeral-pool") >= options.maxEphemeralContexts) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      `Ephemeral context cap (${String(options.maxEphemeralContexts)}) reached`,
    );
  }
  const browser = await options.ensureSharedBrowser();
  const context = await options.adapter.createIsolatedContext(browser, {
    viewport: input.viewport,
    colorScheme: input.colorScheme,
    recordVideoDir: options.recordVideoDir,
  });
  return {
    context,
    mode: "ephemeral-pool",
    tempProfileDir: null,
    extensionsLoaded: [],
  };
}
