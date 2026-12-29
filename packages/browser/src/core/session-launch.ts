import { mkdir, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { Browser, BrowserContext } from "patchright-core";
import type { SessionDetail } from "#contract/accessibility-schemas.ts";
import type {
  CreateSessionInput,
  ScopeName,
  SessionInfo,
  StartProfileInput,
} from "#contract/schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import {
  DEFAULT_PROFILE_IDLE_TTL_SECONDS,
  DEFAULT_SESSION_TTL_SECONDS,
} from "#protocol/paths.ts";
import {
  assertAllowedProfile,
  BrowserPolicyError,
  isTemporaryProfileName,
} from "#security/policy.ts";
import { createSecretSessionState } from "./secret-state.ts";
import { bestEffort, type ManagedSession, type ManagedTab } from "./types.ts";

export function assertScopeOwnsSession(
  scope: ScopeName,
  session: ManagedSession,
  action: "access" | "revoke",
): void {
  if (session.profileName !== null) {
    // A persistent profile runs once and is shared by every scope that may use
    // it: Bazarr and Media both drive "subhd", and Hub may start either.
    assertAllowedProfile(scope, session.profileName);
    return;
  }
  if (scope !== "local" && scope !== "hub" && session.scope !== scope) {
    throw new BrowserPolicyError(
      "FORBIDDEN",
      `Scope "${scope}" cannot ${action} session "${session.id}"`,
    );
  }
}

export async function cleanupSessionRecord(options: {
  readonly sessionId: string;
  readonly sessions: Map<string, ManagedSession>;
  readonly profileSessions: Map<string, string>;
  readonly tabs: Map<string, ManagedTab>;
}): Promise<void> {
  const session = options.sessions.get(options.sessionId);
  if (session === undefined) return;
  options.sessions.delete(options.sessionId);
  if (
    session.profileName !== null &&
    options.profileSessions.get(session.profileName) === options.sessionId
  ) {
    options.profileSessions.delete(session.profileName);
  }
  for (const tabId of session.tabIds) options.tabs.delete(tabId);
  if (session.tempProfileDir !== null) {
    const dir = session.tempProfileDir;
    await bestEffort(() => rm(dir, { recursive: true, force: true }));
  }
}

export function buildEphemeralSessionRecord(options: {
  readonly sessionId: string;
  readonly scope: ScopeName;
  readonly input: CreateSessionInput;
  readonly launched: LaunchedContextResult;
  readonly recordVideoDir: string | undefined;
}): ManagedSession {
  const now = Date.now();
  return {
    id: options.sessionId,
    agentId: options.input.agentId ?? null,
    worktree: options.input.worktree ?? null,
    scope: options.scope,
    engine: options.input.engine,
    mode: options.launched.mode,
    profileName: null,
    headed: options.input.headed,
    humanize: options.input.humanize,
    extensionsLoaded: options.launched.extensionsLoaded,
    context: options.launched.context,
    tempProfileDir: options.launched.tempProfileDir,
    recordVideoDir: options.recordVideoDir ?? null,
    tabIds: new Set<string>(),
    secretState: createSecretSessionState(),
    createdAt: new Date(now).toISOString(),
    lastActiveAt: now,
    ttlMs: (options.input.ttlSeconds ?? DEFAULT_SESSION_TTL_SECONDS) * 1000,
  };
}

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

/** A session with every open page counted, including pages with no tab ID. */
export function describeSession(session: ManagedSession): SessionDetail {
  return {
    ...formatSessionInfo(session),
    openPages: session.context.pages().length,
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
  readonly ensureSharedBrowser: () => Promise<Browser>;
  readonly getBinaryPath: () => Promise<string | null>;
  readonly getExtensionDirs: (want: boolean) => Promise<{
    readonly dirs: string[];
    readonly ids: string[];
  }>;
}): Promise<LaunchedContextResult> {
  const { input } = options;
  if (input.extensions || input.headed) {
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

export async function launchPersistentProfileSession(options: {
  readonly sessionId: string;
  readonly scope: ScopeName;
  readonly name: string;
  readonly input: StartProfileInput;
  readonly profilesDir: string;
  readonly adapter: BrowserEngineAdapter;
  readonly useXvfbForStealth: boolean;
  readonly getBinaryPath: () => Promise<string | null>;
  readonly getExtensionDirs: (want: boolean) => Promise<{
    readonly dirs: string[];
    readonly ids: string[];
  }>;
}): Promise<ManagedSession> {
  const profileDir = path.join(options.profilesDir, options.name);
  await mkdir(profileDir, { recursive: true });
  const [binaryPath, ext] = await Promise.all([
    options.getBinaryPath(),
    options.getExtensionDirs(options.input.extensions),
  ]);
  const context = await options.adapter.launchPersistentContext({
    profileDir,
    ...(binaryPath === null ? {} : { executablePath: binaryPath }),
    headless: !options.input.headed,
    useXvfb: !options.input.headed && options.useXvfbForStealth,
    // Reddit shows a logged-out visitor on HTTP/2 a CAPTCHA instead of the
    // public page that this profile is for. Signed-in profiles are let through.
    disableHttp2: isTemporaryProfileName(options.name),
    extensionDirs: ext.dirs,
    viewport: options.input.viewport,
  });
  const now = Date.now();
  return {
    id: options.sessionId,
    agentId: options.input.agentId ?? null,
    worktree: null,
    scope: options.scope,
    engine: "chromium",
    mode: "persistent-profile",
    profileName: options.name,
    headed: options.input.headed,
    humanize: options.input.humanize,
    extensionsLoaded: ext.ids,
    context,
    tempProfileDir: null,
    recordVideoDir: null,
    tabIds: new Set<string>(),
    secretState: createSecretSessionState(),
    createdAt: new Date(now).toISOString(),
    lastActiveAt: now,
    ttlMs: DEFAULT_PROFILE_IDLE_TTL_SECONDS * 1000,
  };
}
