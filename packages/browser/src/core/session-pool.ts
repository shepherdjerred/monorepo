import { randomUUID } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import path from "node:path";
import type { Browser } from "patchright-core";
import type { BrowserEvent } from "#contract/fleet-schemas.ts";
import {
  type CreateSessionInput,
  type OpenTabInput,
  ProfileNameSchema,
  type ScopeName,
  type SessionInfo,
  type StartProfileInput,
} from "#contract/schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import {
  DEFAULT_PROFILE_IDLE_TTL_SECONDS,
  DEFAULT_SESSION_TTL_SECONDS,
} from "#protocol/paths.ts";
import {
  assertAllowedProfile,
  assertScopeCapability,
  type BrowserCapability,
  BrowserPolicyError,
} from "#security/policy.ts";
import { formatSessionInfo, launchEphemeralContext } from "./session-launch.ts";
import {
  bestEffort,
  BrowserNotFoundError,
  type ManagedSession,
  type ManagedTab,
} from "./types.ts";

export type PoolRuntimeConfig = {
  readonly adapter: BrowserEngineAdapter;
  readonly profilesDir: string;
  readonly recordingsDir: string;
  readonly capabilityOverrides?:
    | Readonly<Partial<Record<BrowserCapability, boolean>>>
    | undefined;
  readonly maxEphemeralContexts: number;
  readonly maxPersistentBrowsers: number;
  readonly useXvfbForStealth: boolean;
  readonly getBinaryPath: () => Promise<string | null>;
  readonly getExtensionDirs: (wantExtensions: boolean) => Promise<{
    readonly dirs: string[];
    readonly ids: string[];
  }>;
  readonly recordEvent: (
    event: Omit<BrowserEvent, "id" | "timestamp" | "host">,
  ) => void;
  readonly touch: () => void;
  readonly tabs: Map<string, ManagedTab>;
};

export class SessionPool {
  readonly sessions = new Map<string, ManagedSession>();
  readonly profileSessions = new Map<string, string>();
  private sharedBrowser: Browser | null = null;
  private sharedBrowserPending: Promise<Browser> | null = null;

  constructor(private readonly cfg: PoolRuntimeConfig) {}

  isSharedPoolRunning(): boolean {
    return this.sharedBrowser?.isConnected() === true;
  }

  private async launchSharedLocked(): Promise<Browser> {
    try {
      const binaryPath = await this.cfg.getBinaryPath();
      const browser = await this.cfg.adapter.launchSharedBrowser({
        ...(binaryPath === null ? {} : { executablePath: binaryPath }),
        headless: true,
      });
      browser.on("disconnected", () => {
        if (this.sharedBrowser === browser) this.sharedBrowser = null;
      });
      this.sharedBrowser = browser;
      return browser;
    } finally {
      this.sharedBrowserPending = null;
    }
  }

  ensureSharedBrowser(): Promise<Browser> {
    if (this.sharedBrowser?.isConnected() === true) {
      return Promise.resolve(this.sharedBrowser);
    }
    this.sharedBrowserPending ??= this.launchSharedLocked();
    return this.sharedBrowserPending;
  }

  private countByMode(mode: "ephemeral-pool" | "persistent-profile"): number {
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.mode === mode) count += 1;
    }
    return count;
  }

  getOwnedSession(scope: ScopeName, sessionId: string): ManagedSession {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      throw new BrowserNotFoundError(`Session "${sessionId}" not found`);
    }
    if (scope !== "local" && scope !== "hub" && session.scope !== scope) {
      throw new BrowserPolicyError(
        "FORBIDDEN",
        `Scope "${scope}" cannot access session "${sessionId}"`,
      );
    }
    return session;
  }

  listSessions(scope: ScopeName): SessionInfo[] {
    const out: SessionInfo[] = [];
    for (const s of this.sessions.values()) {
      if (scope === "local" || scope === "hub" || s.scope === scope) {
        out.push(formatSessionInfo(s));
      }
    }
    return out;
  }

  private async cleanupRecord(sessionId: string): Promise<void> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return;
    this.sessions.delete(sessionId);
    if (
      session.profileName !== null &&
      this.profileSessions.get(session.profileName) === sessionId
    ) {
      this.profileSessions.delete(session.profileName);
    }
    for (const tabId of session.tabIds) this.cfg.tabs.delete(tabId);
    if (session.tempProfileDir !== null) {
      const dir = session.tempProfileDir;
      await bestEffort(() => rm(dir, { recursive: true, force: true }));
    }
  }

  async revokeSession(scope: ScopeName, sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return false;
    if (scope !== "local" && scope !== "hub" && session.scope !== scope) {
      throw new BrowserPolicyError(
        "FORBIDDEN",
        `Scope "${scope}" cannot revoke session "${sessionId}"`,
      );
    }
    await this.cleanupRecord(sessionId);
    await bestEffort(() => session.context.close());
    this.cfg.recordEvent({
      kind: "session_revoked",
      sessionId,
      profileName: session.profileName,
      agentId: session.agentId,
      url: null,
      detail: `Revoked session (${scope})`,
    });
    return true;
  }

  async createSession(
    scope: ScopeName,
    input: CreateSessionInput,
  ): Promise<SessionInfo> {
    assertScopeCapability(scope, "browse", this.cfg.capabilityOverrides);
    this.cfg.touch();
    if (input.engine !== "chromium") {
      throw new BrowserPolicyError(
        "BAD_REQUEST",
        `Engine "${input.engine}" is not enabled yet; currently supported: chromium`,
      );
    }
    if (input.profileName !== undefined) {
      return this.startProfile(scope, {
        name: input.profileName,
        headed: input.headed,
        humanize: input.humanize,
        extensions: input.extensions,
        viewport: input.viewport,
        agentId: input.agentId,
      });
    }

    const sessionId = `ses_${randomUUID().slice(0, 12)}`;
    const recordVideoDir = input.recordVideo
      ? path.join(this.cfg.recordingsDir, sessionId)
      : undefined;
    if (recordVideoDir !== undefined) {
      await mkdir(recordVideoDir, { recursive: true });
    }
    const launched = await launchEphemeralContext({
      sessionId,
      input,
      recordVideoDir,
      adapter: this.cfg.adapter,
      useXvfbForStealth: this.cfg.useXvfbForStealth,
      maxEphemeralContexts: this.cfg.maxEphemeralContexts,
      maxPersistentBrowsers: this.cfg.maxPersistentBrowsers,
      countByMode: (mode) => this.countByMode(mode),
      ensureSharedBrowser: () => this.ensureSharedBrowser(),
      getBinaryPath: this.cfg.getBinaryPath,
      getExtensionDirs: this.cfg.getExtensionDirs,
    });
    const now = Date.now();
    const session: ManagedSession = {
      id: sessionId,
      agentId: input.agentId ?? null,
      worktree: input.worktree ?? null,
      scope,
      engine: input.engine,
      mode: launched.mode,
      profileName: null,
      headed: input.headed,
      humanize: input.humanize,
      extensionsLoaded: launched.extensionsLoaded,
      context: launched.context,
      tempProfileDir: launched.tempProfileDir,
      recordVideoDir: recordVideoDir ?? null,
      tabIds: new Set<string>(),
      createdAt: new Date(now).toISOString(),
      lastActiveAt: now,
      ttlMs: (input.ttlSeconds ?? DEFAULT_SESSION_TTL_SECONDS) * 1000,
    };
    this.sessions.set(sessionId, session);
    launched.context.on("close", () => {
      void this.cleanupRecord(sessionId);
    });
    this.cfg.recordEvent({
      kind: "session_created",
      sessionId,
      profileName: null,
      agentId: session.agentId,
      url: null,
      detail: `Created ${launched.mode} session (${scope})`,
    });
    return formatSessionInfo(session);
  }

  async startProfile(
    scope: ScopeName,
    input: StartProfileInput,
  ): Promise<SessionInfo> {
    assertScopeCapability(scope, "browse", this.cfg.capabilityOverrides);
    const name = ProfileNameSchema.parse(input.name);
    assertAllowedProfile(scope, name);
    this.cfg.touch();

    const existingId = this.profileSessions.get(name);
    if (existingId !== undefined) {
      const existing = this.sessions.get(existingId);
      if (existing !== undefined) {
        existing.lastActiveAt = Date.now();
        return formatSessionInfo(existing);
      }
      this.profileSessions.delete(name);
    }
    if (
      this.countByMode("persistent-profile") >= this.cfg.maxPersistentBrowsers
    ) {
      throw new BrowserPolicyError(
        "FORBIDDEN",
        `Persistent browser cap (${String(this.cfg.maxPersistentBrowsers)}) reached`,
      );
    }
    const profileDir = path.join(this.cfg.profilesDir, name);
    await mkdir(profileDir, { recursive: true });
    const [binaryPath, ext] = await Promise.all([
      this.cfg.getBinaryPath(),
      this.cfg.getExtensionDirs(input.extensions),
    ]);
    const sessionId = `ses_${randomUUID().slice(0, 12)}`;
    const context = await this.cfg.adapter.launchPersistentContext({
      profileDir,
      ...(binaryPath === null ? {} : { executablePath: binaryPath }),
      headless: !input.headed,
      useXvfb: !input.headed && this.cfg.useXvfbForStealth,
      extensionDirs: ext.dirs,
      viewport: input.viewport,
    });
    const now = Date.now();
    const session: ManagedSession = {
      id: sessionId,
      agentId: input.agentId ?? null,
      worktree: null,
      scope,
      engine: "chromium",
      mode: "persistent-profile",
      profileName: name,
      headed: input.headed,
      humanize: input.humanize,
      extensionsLoaded: ext.ids,
      context,
      tempProfileDir: null,
      recordVideoDir: null,
      tabIds: new Set<string>(),
      createdAt: new Date(now).toISOString(),
      lastActiveAt: now,
      ttlMs: DEFAULT_PROFILE_IDLE_TTL_SECONDS * 1000,
    };
    this.sessions.set(sessionId, session);
    this.profileSessions.set(name, sessionId);
    context.on("close", () => {
      void this.cleanupRecord(sessionId);
    });
    this.cfg.recordEvent({
      kind: "profile_started",
      sessionId,
      profileName: name,
      agentId: session.agentId,
      url: null,
      detail: `Started profile "${name}"`,
    });
    return formatSessionInfo(session);
  }

  async stopProfile(scope: ScopeName, rawName: string): Promise<boolean> {
    const name = ProfileNameSchema.parse(rawName);
    assertAllowedProfile(scope, name);
    const sessionId = this.profileSessions.get(name);
    if (sessionId === undefined) return false;
    const stopped = await this.revokeSession(scope, sessionId);
    if (stopped) {
      this.cfg.recordEvent({
        kind: "profile_stopped",
        sessionId,
        profileName: name,
        agentId: null,
        url: null,
        detail: `Stopped persistent profile "${name}"`,
      });
    }
    return stopped;
  }

  async reapExpired(nowMs: number = Date.now()): Promise<string[]> {
    const expiredIds: string[] = [];
    for (const s of this.sessions.values()) {
      if (!s.headed && nowMs - s.lastActiveAt >= s.ttlMs) {
        expiredIds.push(s.id);
      }
    }
    for (const id of expiredIds) {
      await bestEffort(() => this.revokeSession("local", id));
    }
    if (
      this.sharedBrowser !== null &&
      this.countByMode("ephemeral-pool") === 0
    ) {
      const browser = this.sharedBrowser;
      this.sharedBrowser = null;
      await bestEffort(() => browser.close());
    }
    return expiredIds;
  }

  async resolveForOpen(
    scope: ScopeName,
    input: OpenTabInput,
  ): Promise<ManagedSession> {
    if (input.sessionId !== undefined) {
      return this.getOwnedSession(scope, input.sessionId);
    }
    const info =
      input.profileName === undefined
        ? await this.createSession(scope, {
            engine: "chromium",
            extensions: false,
            headed: false,
            humanize: false,
            recordVideo: false,
          })
        : await this.startProfile(scope, {
            name: input.profileName,
            headed: false,
            humanize: true,
            extensions: true,
          });
    return this.getOwnedSession(scope, info.id);
  }

  async shutdown(): Promise<void> {
    for (const id of this.sessions.keys()) {
      await bestEffort(() => this.revokeSession("local", id));
    }
    if (this.sharedBrowser !== null) {
      const browser = this.sharedBrowser;
      this.sharedBrowser = null;
      await bestEffort(() => browser.close());
    }
  }
}
