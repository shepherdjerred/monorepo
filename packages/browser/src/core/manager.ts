import { randomUUID } from "node:crypto";
import { mkdir } from "node:fs/promises";
import os from "node:os";
import type * as Fleet from "#contract/fleet-schemas.ts";
import type * as Wire from "#contract/schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import { ChromiumAdapter } from "#engine/chromium.ts";
import {
  assertScopeCapability,
  type BrowserCapability,
  DEFAULT_NAVIGATION_POLICY,
  type NavigationPolicy,
  sanitizeUrl,
} from "#security/policy.ts";
import { BrowserEnvironment, runBrowserDoctor } from "./doctor.ts";
import { buildDaemonStatus, buildFleetOverview } from "./fleet.ts";
import { createProfileDir, listProfileInfos } from "./profiles.ts";
import { SessionPool } from "./session-pool.ts";
import * as TA from "./tab-actions.ts";
import * as TQ from "./tab-queries.ts";
import {
  closeManagedTab,
  listManagedTabs,
  navigateManagedTab,
  openManagedTab,
} from "./tabs.ts";
import {
  type BrowserManagerOptions,
  BrowserNotFoundError,
  type ManagedSession,
  type ManagedTab,
  pushBounded,
} from "./types.ts";

const MAX_EVENTS = 200;

export class BrowserManager {
  readonly host: string;
  readonly hostKind: "cluster" | "workstation";
  readonly startedAt: string;
  private readonly startedMs: number;
  private readonly adapter: BrowserEngineAdapter;
  private readonly env: BrowserEnvironment;
  private readonly profilesDir: string;
  private readonly extensionsDir: string;
  private readonly recordingsDir: string;
  private readonly idpiMode: Wire.IdpiBlockMode;
  private readonly extraTrustedDomains: readonly string[];
  private readonly navigationPolicy: NavigationPolicy;
  private readonly capabilityOverrides:
    | Readonly<Partial<Record<BrowserCapability, boolean>>>
    | undefined;
  private readonly xvfbDisplay: string | null;
  private readonly onActivity: (() => void) | undefined;

  private readonly tabs = new Map<string, ManagedTab>();
  private readonly events: Fleet.BrowserEvent[] = [];
  private readonly heartbeats = new Map<string, Fleet.HostHeartbeat>();
  private readonly pool: SessionPool;

  constructor(options: BrowserManagerOptions) {
    this.host = options.host ?? os.hostname();
    this.hostKind = options.hostKind ?? "workstation";
    this.startedMs = Date.now();
    this.startedAt = new Date(this.startedMs).toISOString();
    this.adapter = options.adapter ?? new ChromiumAdapter();
    this.profilesDir = options.profilesDir;
    this.extensionsDir = options.extensionsDir;
    this.recordingsDir = options.recordingsDir;
    this.env = new BrowserEnvironment(
      this.adapter,
      options.browsersDir,
      options.extensionsDir,
      options.extensionsManifestPath,
    );
    this.idpiMode = options.idpiMode ?? "untrusted-external";
    this.extraTrustedDomains = options.extraTrustedDomains ?? [];
    this.navigationPolicy =
      options.navigationPolicy ?? DEFAULT_NAVIGATION_POLICY;
    this.capabilityOverrides = options.capabilityOverrides;
    const useXvfbForStealth = options.useXvfbForStealth ?? false;
    this.xvfbDisplay =
      options.xvfbDisplay ??
      (useXvfbForStealth ? (Bun.env["DISPLAY"] ?? null) : null);
    this.onActivity = options.onActivity;

    this.pool = new SessionPool({
      adapter: this.adapter,
      profilesDir: this.profilesDir,
      recordingsDir: this.recordingsDir,
      capabilityOverrides: this.capabilityOverrides,
      maxEphemeralContexts: options.maxEphemeralContexts ?? 16,
      maxPersistentBrowsers: options.maxPersistentBrowsers ?? 4,
      useXvfbForStealth,
      getBinaryPath: async () => {
        if (this.env.binaryPath === null) await this.env.refresh();
        return this.env.binaryPath;
      },
      getExtensionDirs: (want) => this.env.resolveExtensionDirs(want),
      recordEvent: (e) => {
        this.recordEvent(e);
      },
      touch: () => {
        this.onActivity?.();
      },
      tabs: this.tabs,
    });
  }

  private recordEvent(
    e: Omit<Fleet.BrowserEvent, "id" | "timestamp" | "host">,
  ): void {
    pushBounded(
      this.events,
      {
        id: `evt_${randomUUID().slice(0, 12)}`,
        timestamp: new Date().toISOString(),
        host: this.host,
        ...e,
        url: e.url === null ? null : sanitizeUrl(e.url),
      },
      MAX_EVENTS,
    );
  }

  private recordTabEvent(
    kind: Fleet.BrowserEvent["kind"],
    session: ManagedSession,
    url: string | null,
    detail: string,
  ): void {
    this.recordEvent({
      kind,
      sessionId: session.id,
      profileName: session.profileName,
      agentId: session.agentId,
      url,
      detail,
    });
  }

  async init(): Promise<void> {
    await Promise.all([
      mkdir(this.profilesDir, { recursive: true }),
      mkdir(this.extensionsDir, { recursive: true }),
      mkdir(this.recordingsDir, { recursive: true }),
    ]);
    await this.env.refresh();
  }

  private getOwnedTab(scope: Wire.ScopeName, tabId: string) {
    const tab = this.tabs.get(tabId);
    if (tab === undefined) {
      throw new BrowserNotFoundError(`Tab "${tabId}" not found`);
    }
    const session = this.pool.getOwnedSession(scope, tab.sessionId);
    const now = Date.now();
    tab.lastActiveAt = now;
    session.lastActiveAt = now;
    this.onActivity?.();
    return { tab, session };
  }

  createSession = (s: Wire.ScopeName, i: Wire.CreateSessionInput) =>
    this.pool.createSession(s, i);
  listSessions = (s: Wire.ScopeName) => this.pool.listSessions(s);
  revokeSession = (s: Wire.ScopeName, id: string) =>
    this.pool.revokeSession(s, id);
  startProfile = (s: Wire.ScopeName, i: Wire.StartProfileInput) =>
    this.pool.startProfile(s, i);
  stopProfile = (s: Wire.ScopeName, name: string) =>
    this.pool.stopProfile(s, name);
  reapExpired = (nowMs?: number) => this.pool.reapExpired(nowMs);
  shutdown = () => this.pool.shutdown();

  listProfiles(scope: Wire.ScopeName): Promise<Wire.ProfileInfo[]> {
    return listProfileInfos({
      profilesDir: this.profilesDir,
      scope,
      profileSessions: this.pool.profileSessions,
      sessions: this.pool.sessions,
    });
  }

  createProfile(scope: Wire.ScopeName, rawName: string) {
    assertScopeCapability(scope, "browse", this.capabilityOverrides);
    return createProfileDir({
      profilesDir: this.profilesDir,
      scope,
      rawName,
      profileSessions: this.pool.profileSessions,
      sessions: this.pool.sessions,
    });
  }

  async openTab(scope: Wire.ScopeName, input: Wire.OpenTabInput) {
    assertScopeCapability(scope, "browse", this.capabilityOverrides);
    if (input.initScript !== undefined)
      assertScopeCapability(scope, "addInitScript", this.capabilityOverrides);
    this.onActivity?.();
    const session = await this.pool.resolveForOpen(scope, input);
    return openManagedTab({
      session,
      input,
      navigationPolicy: this.navigationPolicy,
      tabs: this.tabs,
      onNavigationError: (url, detail) => {
        this.recordTabEvent("navigation_error", session, url, detail);
      },
      closeOnFailure: async (tabId) => {
        await this.closeTab(scope, tabId);
      },
    });
  }
  listTabs(
    scope: Wire.ScopeName,
    filter?: {
      readonly sessionId?: string | undefined;
      readonly profileName?: string | undefined;
    },
  ) {
    return listManagedTabs({
      scope,
      tabs: this.tabs,
      sessions: this.pool.sessions,
      filter,
    });
  }
  closeTab(scope: Wire.ScopeName, tabId: string): Promise<boolean> {
    return closeManagedTab({
      scope,
      tabId,
      tabs: this.tabs,
      sessions: this.pool.sessions,
      assertOwned: (s, id) => {
        this.pool.getOwnedSession(s, id);
      },
    });
  }

  navigate(scope: Wire.ScopeName, input: Wire.NavigateInput) {
    assertScopeCapability(scope, "browse", this.capabilityOverrides);
    const { tab, session } = this.getOwnedTab(scope, input.tabId);
    return navigateManagedTab({
      tab,
      input,
      navigationPolicy: this.navigationPolicy,
      onNavigationError: (url, detail) => {
        this.recordTabEvent("navigation_error", session, url, detail);
      },
    });
  }

  wait = (s: Wire.ScopeName, i: Wire.WaitInput) =>
    TQ.waitOnTab(this.getOwnedTab(s, i.tabId).tab, i);
  getUrl = (s: Wire.ScopeName, tabId: string) => ({
    url: this.getOwnedTab(s, tabId).tab.page.url(),
  });
  async getHtml(s: Wire.ScopeName, tabId: string) {
    const target = TA.activeTarget(this.getOwnedTab(s, tabId).tab);
    return { html: await target.content(), url: target.url() };
  }
  getText(s: Wire.ScopeName, tabId: string, maxChars = 32_000) {
    const { tab, session } = this.getOwnedTab(s, tabId);
    return TQ.readTabText({
      tab,
      maxChars,
      idpiMode: this.idpiMode,
      extraTrustedDomains: this.extraTrustedDomains,
      onBlocked: (url, detail) => {
        this.recordTabEvent("idpi_blocked", session, url, detail);
      },
    });
  }
  snapshot(s: Wire.ScopeName, i: Wire.SnapshotInput) {
    const { tab, session } = this.getOwnedTab(s, i.tabId);
    return TA.buildTabSnapshot({
      adapter: this.adapter,
      tab,
      input: i,
      idpiMode: this.idpiMode,
      extraTrustedDomains: this.extraTrustedDomains,
      onWarning: (url, detail) => {
        this.recordTabEvent("idpi_warning", session, url, detail);
      },
      onBlocked: (url, detail) => {
        this.recordTabEvent("idpi_blocked", session, url, detail);
      },
    });
  }
  async action(s: Wire.ScopeName, i: Wire.ActionInput) {
    assertScopeCapability(s, "browse", this.capabilityOverrides);
    const { tab, session } = this.getOwnedTab(s, i.tabId);
    try {
      return await TA.executeTabAction(this.adapter, tab, session, i);
    } catch (error) {
      this.recordTabEvent(
        "action_error",
        session,
        tab.page.url(),
        `${i.kind} failed: ${error instanceof Error ? error.message : String(error)}`,
      );
      throw error;
    }
  }
  screenshot = (s: Wire.ScopeName, i: Wire.ScreenshotInput) =>
    TA.captureTabScreenshot(this.adapter, this.getOwnedTab(s, i.tabId).tab, i);
  evaluate(s: Wire.ScopeName, i: Wire.EvaluateInput) {
    assertScopeCapability(s, "evaluate", this.capabilityOverrides);
    return TQ.evaluateOnTab({
      tab: this.getOwnedTab(s, i.tabId).tab,
      input: i,
      idpiMode: this.idpiMode,
      extraTrustedDomains: this.extraTrustedDomains,
    });
  }
  async addInitScript(s: Wire.ScopeName, i: Wire.AddInitScriptInput) {
    assertScopeCapability(s, "addInitScript", this.capabilityOverrides);
    await this.getOwnedTab(s, i.tabId).tab.page.addInitScript(i.script);
    return { ok: true };
  }
  networkCapture(s: Wire.ScopeName, i: Wire.NetworkFilter) {
    assertScopeCapability(s, "networkIntercept", this.capabilityOverrides);
    return TQ.filterTabNetwork(this.getOwnedTab(s, i.tabId).tab, i);
  }
  consoleLogs = (s: Wire.ScopeName, tabId: string, clear = false) =>
    TQ.readTabConsole(this.getOwnedTab(s, tabId).tab, clear);
  pageErrors = (s: Wire.ScopeName, tabId: string, clear = false) =>
    TQ.readTabErrors(this.getOwnedTab(s, tabId).tab, clear);
  switchFrame = (s: Wire.ScopeName, i: Wire.FrameInput) =>
    TA.resolveTargetFrame(this.adapter, this.getOwnedTab(s, i.tabId).tab, i);
  setEmulation = (s: Wire.ScopeName, i: Wire.EmulationInput) =>
    TQ.applyTabEmulation(this.getOwnedTab(s, i.tabId).tab, i);
  queryElement = (s: Wire.ScopeName, i: Wire.ElementQueryInput) =>
    TA.queryTabElement(this.adapter, this.getOwnedTab(s, i.tabId).tab, i);
  async saveVideoPath(s: Wire.ScopeName, tabId: string) {
    const video = this.getOwnedTab(s, tabId).tab.page.video();
    if (video === null) return { videoPath: null };
    await this.closeTab(s, tabId);
    return { videoPath: await video.path() };
  }

  async doctor(): Promise<Fleet.DoctorReport> {
    await this.env.refresh();
    const report = await runBrowserDoctor({
      host: this.host,
      binaryPath: this.env.binaryPath,
      binaryVersion: this.env.binaryVersion,
      extensions: this.env.cachedExtensions,
      adapter: this.adapter,
      ensureSharedBrowser: () => this.pool.ensureSharedBrowser(),
    });
    this.recordEvent({
      kind: "doctor_run",
      sessionId: null,
      profileName: null,
      agentId: null,
      url: null,
      detail: report.ok ? "doctor passed" : "doctor reported issues",
    });
    return report;
  }

  async status(scope: Wire.ScopeName = "local"): Promise<Fleet.DaemonStatus> {
    const [profiles, tabs] = await Promise.all([
      this.listProfiles(scope),
      this.listTabs(scope),
    ]);
    return buildDaemonStatus({
      host: this.host,
      startedAt: this.startedAt,
      startedMs: this.startedMs,
      chromiumPath: this.env.binaryPath,
      chromiumVersion: this.env.binaryVersion,
      xvfbDisplay: this.xvfbDisplay,
      sharedPoolRunning: this.pool.isSharedPoolRunning(),
      idpiMode: this.idpiMode,
      extensions: this.env.cachedExtensions,
      sessions: this.listSessions(scope),
      profiles,
      tabs,
      recentEvents: this.events,
    });
  }

  recordHeartbeat(scope: Wire.ScopeName, heartbeat: Fleet.HostHeartbeat) {
    assertScopeCapability(scope, "heartbeat", this.capabilityOverrides);
    this.heartbeats.set(heartbeat.host, heartbeat);
    return { ok: true };
  }

  async fleetOverview(scope: Wire.ScopeName): Promise<Fleet.FleetOverview> {
    assertScopeCapability(scope, "admin", this.capabilityOverrides);
    return buildFleetOverview({
      local: await this.status(scope),
      hostKind: this.hostKind,
      heartbeats: this.heartbeats,
    });
  }
}
