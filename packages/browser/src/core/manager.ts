import { mkdir } from "node:fs/promises";
import os from "node:os";
import type { AccessibilitySnapshotInput } from "#contract/accessibility-schemas.ts";
import type * as Fleet from "#contract/fleet-schemas.ts";
import type * as Wire from "#contract/schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import { ChromiumAdapter } from "#engine/chromium.ts";
import {
  assertScopeCapability,
  type BrowserCapability,
  DEFAULT_NAVIGATION_POLICY,
  type NavigationPolicy,
} from "#security/policy.ts";
import { readElementState } from "./accessibility/element-state.ts";
import { BrowserEnvironment, runBrowserDoctor } from "./doctor.ts";
import { EventLog } from "./event-log.ts";
import { buildDaemonStatus, buildFleetOverview } from "./fleet.ts";
import { FailureReports } from "./failure-reports.ts";
import { ProfileStore } from "./profiles.ts";
import { reportUrl } from "./report-redaction.ts";
import { describeSession } from "./session-launch.ts";
import { SessionPool } from "./session-pool.ts";
import { TabOperations } from "./tab-operations.ts";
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
  type ManagedTab,
} from "./types.ts";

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
  private readonly navigationPolicy: NavigationPolicy;
  private readonly capabilityOverrides:
    | Readonly<Partial<Record<BrowserCapability, boolean>>>
    | undefined;
  private readonly xvfbDisplay: string | null;
  private readonly onActivity: (() => void) | undefined;

  private readonly tabs = new Map<string, ManagedTab>();
  private readonly events: EventLog;
  private readonly heartbeats = new Map<string, Fleet.HostHeartbeat>();
  private readonly operations: TabOperations;
  readonly reports: FailureReports;
  readonly pool: SessionPool;
  readonly profiles: ProfileStore;

  constructor(options: BrowserManagerOptions) {
    this.host = options.host ?? os.hostname();
    this.hostKind = options.hostKind ?? "workstation";
    this.startedMs = Date.now();
    this.startedAt = new Date(this.startedMs).toISOString();
    this.events = new EventLog(this.host);
    this.reports = new FailureReports({
      host: this.host,
      directory: options.reportsDir,
      enabled: options.failureReportsEnabled ?? true,
      onSaveError: (error) => options.onReportSaveError?.(error),
      capabilityOverrides: options.capabilityOverrides,
      getOwnedTab: (scope, tabId) => this.getOwnedTab(scope, tabId),
    });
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
    this.operations = new TabOperations({
      adapter: this.adapter,
      tabs: this.tabs,
      events: this.events,
      reports: this.reports,
      idpiMode: this.idpiMode,
      extraTrustedDomains: options.extraTrustedDomains ?? [],
    });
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
        this.events.record(e);
      },
      touch: () => {
        this.onActivity?.();
      },
      tabs: this.tabs,
    });
    this.profiles = new ProfileStore({
      profilesDir: this.profilesDir,
      pool: this.pool,
      capabilityOverrides: this.capabilityOverrides,
    });
  }

  async init(): Promise<void> {
    await Promise.all([
      mkdir(this.profilesDir, { recursive: true }),
      mkdir(this.extensionsDir, { recursive: true }),
      mkdir(this.recordingsDir, { recursive: true }),
      this.reports.init(),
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

  listProfiles = (s: Wire.ScopeName) => this.profiles.list(s);
  readSession = (s: Wire.ScopeName, id: string) =>
    describeSession(this.pool.getOwnedSession(s, id));

  async openTab(scope: Wire.ScopeName, input: Wire.OpenTabInput) {
    assertScopeCapability(scope, "browse", this.capabilityOverrides);
    if (input.initScript !== undefined)
      assertScopeCapability(scope, "addInitScript", this.capabilityOverrides);
    this.onActivity?.();
    const session = await this.pool.resolveForOpen(scope, input);
    const step =
      input.url === undefined ? "open tab" : `open ${reportUrl(input.url)}`;
    const opened = await openManagedTab({
      session,
      input,
      navigationPolicy: this.navigationPolicy,
      tabs: this.tabs,
      onNavigationError: (tab, error) => {
        this.events.recordTab(
          "navigation_error",
          session,
          input.url ?? null,
          error instanceof Error ? error.message : String(error),
        );
        this.reports.fail({ tab, session }, step, error);
      },
      closeOnFailure: async (tabId) => {
        await this.closeTab(scope, tabId);
      },
    });
    const tab = this.tabs.get(opened.id);
    if (tab !== undefined) this.reports.succeed(tab, step);
    return opened;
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
  async closeTab(scope: Wire.ScopeName, tabId: string): Promise<boolean> {
    const { closed } = await this.closeTabUnlessLast(scope, tabId, false);
    return closed;
  }

  /** With `keepLastHeadedPage`, never closes the window an operator is using. */
  async closeTabUnlessLast(
    scope: Wire.ScopeName,
    tabId: string,
    keepLastHeadedPage: boolean,
  ): Promise<{ closed: boolean; kept: boolean }> {
    await this.reports.settle(tabId);
    return await closeManagedTab({
      scope,
      tabId,
      keepLastHeadedPage,
      tabs: this.tabs,
      sessions: this.pool.sessions,
      assertOwned: (s, id) => {
        this.pool.getOwnedSession(s, id);
      },
    });
  }

  navigate(scope: Wire.ScopeName, input: Wire.NavigateInput) {
    assertScopeCapability(scope, "browse", this.capabilityOverrides);
    const owned = this.getOwnedTab(scope, input.tabId);
    return this.reports.track(owned, `go to ${reportUrl(input.url)}`, () =>
      navigateManagedTab({
        tab: owned.tab,
        input,
        navigationPolicy: this.navigationPolicy,
        onNavigationError: (url, detail) => {
          this.events.recordTab("navigation_error", owned.session, url, detail);
        },
      }),
    );
  }

  wait = (s: Wire.ScopeName, i: Wire.WaitInput) =>
    this.operations.wait(this.getOwnedTab(s, i.tabId), i);
  getUrl = (s: Wire.ScopeName, tabId: string) => ({
    url: this.getOwnedTab(s, tabId).tab.page.url(),
  });
  async getHtml(s: Wire.ScopeName, tabId: string) {
    const target = TA.activeTarget(this.getOwnedTab(s, tabId).tab);
    return { html: await target.content(), url: target.url() };
  }
  getText = (s: Wire.ScopeName, tabId: string, maxChars = 32_000) =>
    this.operations.text(this.getOwnedTab(s, tabId), maxChars);
  snapshot = (s: Wire.ScopeName, i: Wire.SnapshotInput) =>
    this.operations.snapshot(this.getOwnedTab(s, i.tabId), i);
  accessibilitySnapshot = (s: Wire.ScopeName, i: AccessibilitySnapshotInput) =>
    this.operations.accessibilitySnapshot(this.getOwnedTab(s, i.tabId), i);
  capture = (s: Wire.ScopeName, tabId: string) =>
    this.operations.capture(this.getOwnedTab(s, tabId));
  action(s: Wire.ScopeName, i: Wire.ActionInput) {
    assertScopeCapability(s, "browse", this.capabilityOverrides);
    return this.operations.action(this.getOwnedTab(s, i.tabId), i);
  }
  screenshot = (s: Wire.ScopeName, i: Wire.ScreenshotInput) =>
    TA.captureTabScreenshot(this.adapter, this.getOwnedTab(s, i.tabId).tab, i);
  evaluate(s: Wire.ScopeName, i: Wire.EvaluateInput) {
    assertScopeCapability(s, "evaluate", this.capabilityOverrides);
    return this.operations.evaluate(this.getOwnedTab(s, i.tabId), i);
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
  readElementState(
    s: Wire.ScopeName,
    i: { tabId: string; target: string; attribute?: string | undefined },
  ) {
    return readElementState(this.getOwnedTab(s, i.tabId).tab, i);
  }
  /** Whether this tab's refs come from an accessibility snapshot. */
  usesAccessibilityRefs = (s: Wire.ScopeName, tabId: string) =>
    this.getOwnedTab(s, tabId).tab.accessibility !== null;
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
    this.events.record({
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
      recentEvents: this.events.recent,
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
