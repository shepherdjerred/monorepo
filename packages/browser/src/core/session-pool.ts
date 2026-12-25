import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import path from "node:path";
import type { ProfileDetail } from "#contract/accessibility-schemas.ts";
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
  assertAllowedProfile,
  assertScopeCapability,
  type BrowserCapability,
  BrowserPolicyError,
} from "#security/policy.ts";
import {
  assertScopeOwnsSession,
  buildEphemeralSessionRecord,
  cleanupSessionRecord,
  formatSessionInfo,
  launchEphemeralContext,
  launchPersistentProfileSession,
} from "./session-launch.ts";
import { ProfileGuard } from "./profile-guard.ts";
import { SharedBrowser } from "./shared-browser.ts";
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
  private readonly pendingProfileStarts = new Map<
    string,
    Promise<SessionInfo>
  >();
  private readonly profileGuard: ProfileGuard;
  private readonly sharedBrowser: SharedBrowser;
  private inFlightEphemeral = 0;
  private inFlightPersistent = 0;

  constructor(private readonly cfg: PoolRuntimeConfig) {
    this.profileGuard = new ProfileGuard(cfg.profilesDir);
    this.sharedBrowser = new SharedBrowser(async () => {
      const binaryPath = await cfg.getBinaryPath();
      return cfg.adapter.launchSharedBrowser({
        ...(binaryPath === null ? {} : { executablePath: binaryPath }),
        headless: true,
      });
    });
  }

  isSharedPoolRunning = () => this.sharedBrowser.isRunning();
  ensureSharedBrowser = () => this.sharedBrowser.ensure();

  private countByMode(mode: "ephemeral-pool" | "persistent-profile"): number {
    let count = 0;
    for (const s of this.sessions.values()) {
      if (s.mode === mode) count += 1;
    }
    return count;
  }

  private reserveSlot(
    mode: "ephemeral-pool" | "persistent-profile",
  ): () => void {
    const isPersistent = mode === "persistent-profile";
    const cap = isPersistent
      ? this.cfg.maxPersistentBrowsers
      : this.cfg.maxEphemeralContexts;
    const inFlight = isPersistent
      ? this.inFlightPersistent
      : this.inFlightEphemeral;
    if (this.countByMode(mode) + inFlight >= cap) {
      throw new BrowserPolicyError(
        "FORBIDDEN",
        `${isPersistent ? "Persistent browser" : "Ephemeral context"} cap (${String(cap)}) reached`,
      );
    }
    if (isPersistent) this.inFlightPersistent += 1;
    else this.inFlightEphemeral += 1;
    let released = false;
    return () => {
      if (released) return;
      released = true;
      if (isPersistent) this.inFlightPersistent -= 1;
      else this.inFlightEphemeral -= 1;
    };
  }

  getOwnedSession(scope: ScopeName, sessionId: string): ManagedSession {
    const session = this.sessions.get(sessionId);
    if (session === undefined) {
      throw new BrowserNotFoundError(`Session "${sessionId}" not found`);
    }
    assertScopeOwnsSession(scope, session, "access");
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

  private cleanupRecord(sessionId: string): Promise<void> {
    return cleanupSessionRecord({
      sessionId,
      sessions: this.sessions,
      profileSessions: this.profileSessions,
      tabs: this.cfg.tabs,
    });
  }

  private async closeSession(session: ManagedSession): Promise<void> {
    await this.cleanupRecord(session.id);
    await bestEffort(() => session.context.close());
  }

  /** Chrome uses a profile's files in every state except "stopped". */
  profileState(name: string): ProfileDetail["state"] {
    const busy = this.profileGuard.busyWith(name);
    if (busy !== null) return busy;
    if (this.pendingProfileStarts.has(name)) return "starting";
    return this.profileSessions.has(name) ? "running" : "stopped";
  }

  profileSession(name: string): ManagedSession | undefined {
    const sessionId = this.profileSessions.get(name);
    return sessionId === undefined ? undefined : this.sessions.get(sessionId);
  }

  deleteTemporaryProfile = (name: string) =>
    this.profileGuard.deleteTemporary(name, this.profileState(name));

  async revokeSession(scope: ScopeName, sessionId: string): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (session === undefined) return false;
    assertScopeOwnsSession(scope, session, "revoke");
    await this.profileGuard.whileStopping(
      session.profileName,
      this.closeSession(session),
    );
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

    const targetMode =
      input.extensions || input.headed
        ? "persistent-profile"
        : "ephemeral-pool";
    const releaseSlot = this.reserveSlot(targetMode);
    const sessionId = `ses_${randomUUID().slice(0, 12)}`;
    try {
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
        ensureSharedBrowser: () => this.ensureSharedBrowser(),
        getBinaryPath: this.cfg.getBinaryPath,
        getExtensionDirs: this.cfg.getExtensionDirs,
      });
      const session = buildEphemeralSessionRecord({
        sessionId,
        scope,
        input,
        launched,
        recordVideoDir,
      });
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
    } finally {
      releaseSlot();
    }
  }

  private async launchProfileLocked(
    scope: ScopeName,
    name: string,
    input: StartProfileInput,
    releaseSlot: () => void,
  ): Promise<SessionInfo> {
    try {
      await this.profileGuard.beforeStart(name);
      const sessionId = `ses_${randomUUID().slice(0, 12)}`;
      const session = await launchPersistentProfileSession({
        sessionId,
        scope,
        name,
        input,
        profilesDir: this.cfg.profilesDir,
        adapter: this.cfg.adapter,
        useXvfbForStealth: this.cfg.useXvfbForStealth,
        getBinaryPath: this.cfg.getBinaryPath,
        getExtensionDirs: this.cfg.getExtensionDirs,
      });
      this.sessions.set(sessionId, session);
      this.profileSessions.set(name, sessionId);
      session.context.on("close", () => {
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
    } finally {
      this.pendingProfileStarts.delete(name);
      releaseSlot();
    }
  }

  async startProfile(
    scope: ScopeName,
    input: StartProfileInput,
  ): Promise<SessionInfo> {
    const capability = scope === "hub" ? "manageProfiles" : "browse";
    assertScopeCapability(scope, capability, this.cfg.capabilityOverrides);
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
    const pending = this.pendingProfileStarts.get(name);
    if (pending !== undefined) {
      return pending;
    }
    const releaseSlot = this.reserveSlot("persistent-profile");
    const promise = this.launchProfileLocked(scope, name, input, releaseSlot);
    this.pendingProfileStarts.set(name, promise);
    return promise;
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
    if (this.countByMode("ephemeral-pool") === 0) {
      await this.sharedBrowser.close();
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
    // Together, so that every profile is saved before the pod is killed.
    await Promise.all(
      [...this.sessions.keys()].map((id) =>
        bestEffort(() => this.revokeSession("local", id)),
      ),
    );
    await this.sharedBrowser.close();
  }
}
