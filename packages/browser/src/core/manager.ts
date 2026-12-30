import { mkdir } from "node:fs/promises";
import type { AccessibilitySnapshotInput } from "#contract/accessibility-schemas.ts";
import type * as Fleet from "#contract/fleet-schemas.ts";
import type * as Wire from "#contract/schemas.ts";
import type { FillSecretInput } from "#contract/secret-fill-schemas.ts";
import { assertScopeCapability, BrowserPolicyError } from "#security/policy.ts";
import { readElementState } from "./accessibility/element-state.ts";
import { FailureReports } from "./failure-reports.ts";
import {
  buildFleetOverview,
  createManagerRuntime,
  type ManagerRuntime,
  readManagerStatus,
  runManagerDoctor,
} from "./fleet.ts";
import type { ProfileStore } from "./profiles.ts";
import { reportUrl } from "./report-redaction.ts";
import { executeFillSecret } from "./secret-fill.ts";
import {
  assertNotSecretLocked,
  getTabCleanStatus,
  scrubFrameResult,
  scrubLockedText,
} from "./secret-state.ts";
import { describeSession } from "./session-launch.ts";
import type { SessionPool } from "./session-pool.ts";
import * as TA from "./tab-actions.ts";
import { TabOperations } from "./tab-operations.ts";
import * as TQ from "./tab-queries.ts";
import {
  closeManagedTab,
  listManagedTabs,
  navigateManagedTab,
  openManagedTab,
} from "./tabs.ts";
import { type BrowserManagerOptions, BrowserNotFoundError } from "./types.ts";

export class BrowserManager {
  readonly host: string;
  readonly hostKind: "cluster" | "workstation";
  readonly startedAt: string;
  readonly pool: SessionPool;
  readonly profiles: ProfileStore;
  readonly reports: FailureReports;
  private readonly rt: ManagerRuntime;
  private readonly operations: TabOperations;

  constructor(options: BrowserManagerOptions) {
    this.rt = createManagerRuntime(options);
    this.host = this.rt.host;
    this.hostKind = this.rt.hostKind;
    this.startedAt = this.rt.startedAt;
    this.pool = this.rt.pool;
    this.profiles = this.rt.profiles;
    this.reports = new FailureReports({
      host: this.host,
      directory: options.reportsDir,
      enabled: options.failureReportsEnabled ?? true,
      onSaveError: (error) => options.onReportSaveError?.(error),
      capabilityOverrides: options.capabilityOverrides,
      getOwnedTab: (scope, tabId) => this.getOwnedTab(scope, tabId),
    });
    this.operations = new TabOperations({
      adapter: this.rt.adapter,
      tabs: this.rt.tabs,
      events: this.rt.events,
      reports: this.reports,
      idpiMode: this.rt.idpiMode,
      extraTrustedDomains: this.rt.extraTrustedDomains,
    });
  }

  async init(): Promise<void> {
    await Promise.all([
      mkdir(this.rt.profilesDir, { recursive: true }),
      mkdir(this.rt.extensionsDir, { recursive: true }),
      mkdir(this.rt.recordingsDir, { recursive: true }),
      this.reports.init(),
    ]);
    await this.rt.env.refresh();
  }

  private getOwnedTab(scope: Wire.ScopeName, tabId: string) {
    const tab = this.rt.tabs.get(tabId);
    if (tab === undefined) {
      throw new BrowserNotFoundError(`Tab "${tabId}" not found`);
    }
    const session = this.pool.getOwnedSession(scope, tab.sessionId);
    const now = Date.now();
    tab.lastActiveAt = now;
    session.lastActiveAt = now;
    this.rt.onActivity?.();
    return { tab, session };
  }

  private getUnlockedTab(scope: Wire.ScopeName, tabId: string, op: string) {
    const owned = this.getOwnedTab(scope, tabId);
    assertNotSecretLocked(owned.session, op);
    return owned;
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
    assertScopeCapability(scope, "browse", this.rt.capabilityOverrides);
    if (input.initScript !== undefined) {
      assertScopeCapability(
        scope,
        "addInitScript",
        this.rt.capabilityOverrides,
      );
    }
    this.rt.onActivity?.();
    const session = await this.pool.resolveForOpen(scope, input);
    if (input.initScript !== undefined) {
      assertNotSecretLocked(session, "addInitScript");
    }
    const step =
      input.url === undefined ? "open tab" : `open ${reportUrl(input.url)}`;
    const opened = await openManagedTab({
      session,
      input,
      navigationPolicy: this.rt.navigationPolicy,
      tabs: this.rt.tabs,
      onNavigationError: (tab, error) => {
        const message = error instanceof Error ? error.message : String(error);
        this.rt.events.recordTab(
          "navigation_error",
          session,
          input.url === undefined ? null : scrubLockedText(session, input.url),
          scrubLockedText(session, message),
        );
        this.reports.fail({ tab, session }, step, error);
      },
      closeOnFailure: async (tabId) => {
        await this.closeTab(scope, tabId);
      },
    });
    const tab = this.rt.tabs.get(opened.id);
    if (tab !== undefined) this.reports.succeed(tab, step);
    return opened;
  }

  listTabs = (
    scope: Wire.ScopeName,
    filter?: {
      readonly sessionId?: string | undefined;
      readonly profileName?: string | undefined;
    },
  ) =>
    listManagedTabs({
      scope,
      tabs: this.rt.tabs,
      sessions: this.pool.sessions,
      filter,
    });

  async closeTab(scope: Wire.ScopeName, tabId: string): Promise<boolean> {
    const res = await this.closeTabUnlessLast(scope, tabId, false);
    return res.closed;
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
      tabs: this.rt.tabs,
      sessions: this.pool.sessions,
      assertOwned: (s, id) => {
        this.pool.getOwnedSession(s, id);
      },
    });
  }

  navigate(scope: Wire.ScopeName, input: Wire.NavigateInput) {
    assertScopeCapability(scope, "browse", this.rt.capabilityOverrides);
    const owned = this.getOwnedTab(scope, input.tabId);
    return this.reports.track(owned, `go to ${reportUrl(input.url)}`, () =>
      navigateManagedTab({
        session: owned.session,
        tab: owned.tab,
        input,
        navigationPolicy: this.rt.navigationPolicy,
        onNavigationError: (url, detail) => {
          this.rt.events.recordTab(
            "navigation_error",
            owned.session,
            scrubLockedText(owned.session, url),
            scrubLockedText(owned.session, detail),
          );
        },
      }),
    );
  }

  wait = (s: Wire.ScopeName, i: Wire.WaitInput) =>
    this.operations.wait(this.getOwnedTab(s, i.tabId), i);
  getUrl = (s: Wire.ScopeName, tabId: string) => {
    const { tab, session } = this.getOwnedTab(s, tabId);
    return { url: scrubLockedText(session, tab.page.url()) };
  };
  async getHtml(s: Wire.ScopeName, tabId: string) {
    return TQ.readHtml(
      TA.activeTarget(this.getUnlockedTab(s, tabId, "html").tab),
    );
  }
  getText = (s: Wire.ScopeName, tabId: string, maxChars = 32_000) =>
    this.operations.text(this.getOwnedTab(s, tabId), maxChars);
  snapshot = (s: Wire.ScopeName, i: Wire.SnapshotInput) =>
    this.operations.snapshot(this.getOwnedTab(s, i.tabId), i);
  accessibilitySnapshot = (s: Wire.ScopeName, i: AccessibilitySnapshotInput) =>
    this.operations.accessibilitySnapshot(
      this.getUnlockedTab(s, i.tabId, "accessibilitySnapshot"),
      i,
    );
  capture = (s: Wire.ScopeName, tabId: string) =>
    this.operations.capture(this.getUnlockedTab(s, tabId, "capture"));
  action(s: Wire.ScopeName, i: Wire.ActionInput) {
    assertScopeCapability(s, "browse", this.rt.capabilityOverrides);
    return this.operations.action(this.getOwnedTab(s, i.tabId), i);
  }
  screenshot = (s: Wire.ScopeName, i: Wire.ScreenshotInput) =>
    TA.captureTabScreenshot(
      this.rt.adapter,
      this.getUnlockedTab(s, i.tabId, "screenshot").tab,
      i,
    );
  async operatorPreviewScreenshot(
    s: Wire.ScopeName,
    i: Wire.ScreenshotInput,
  ): Promise<Wire.ScreenshotResult> {
    if (s !== "local") {
      throw new BrowserPolicyError(
        "FORBIDDEN",
        `Scope "${s}" is not permitted to use operatorPreviewScreenshot`,
      );
    }
    const { tab } = this.getOwnedTab(s, i.tabId);
    return TA.captureTabScreenshot(this.rt.adapter, tab, i);
  }
  evaluate(s: Wire.ScopeName, i: Wire.EvaluateInput) {
    assertScopeCapability(s, "evaluate", this.rt.capabilityOverrides);
    const owned = this.getUnlockedTab(s, i.tabId, "evaluate");
    owned.session.secretState.evalTainted = true;
    return this.operations.evaluate(owned, i);
  }
  async addInitScript(s: Wire.ScopeName, i: Wire.AddInitScriptInput) {
    assertScopeCapability(s, "addInitScript", this.rt.capabilityOverrides);
    const { tab, session } = this.getUnlockedTab(s, i.tabId, "addInitScript");
    session.secretState.initScriptTainted = true;
    await tab.page.addInitScript(i.script);
    return { ok: true };
  }
  networkCapture(s: Wire.ScopeName, i: Wire.NetworkFilter) {
    assertScopeCapability(s, "networkIntercept", this.rt.capabilityOverrides);
    return TQ.filterTabNetwork(
      this.getUnlockedTab(s, i.tabId, "networkCapture").tab,
      i,
    );
  }
  consoleLogs = (s: Wire.ScopeName, tabId: string, clear = false) => {
    const { tab, session } = this.getOwnedTab(s, tabId);
    return TQ.readTabConsole(session, tab, clear);
  };
  pageErrors = (s: Wire.ScopeName, tabId: string, clear = false) => {
    const { tab, session } = this.getOwnedTab(s, tabId);
    return TQ.readTabErrors(session, tab, clear);
  };
  async switchFrame(s: Wire.ScopeName, i: Wire.FrameInput) {
    const { tab, session } = this.getOwnedTab(s, i.tabId);
    return scrubFrameResult(
      session,
      await TA.resolveTargetFrame(this.rt.adapter, tab, i),
    );
  }
  setEmulation = (s: Wire.ScopeName, i: Wire.EmulationInput) =>
    TQ.applyTabEmulation(this.getOwnedTab(s, i.tabId).tab, i);
  queryElement = (s: Wire.ScopeName, i: Wire.ElementQueryInput) =>
    TA.queryTabElement(
      this.rt.adapter,
      this.getUnlockedTab(s, i.tabId, "queryElement").tab,
      i,
    );
  readElementState = (
    s: Wire.ScopeName,
    i: { tabId: string; target: string; attribute?: string | undefined },
  ) =>
    readElementState(
      this.getUnlockedTab(s, i.tabId, "readElementState").tab,
      i,
    );
  tabCleanStatus = (s: Wire.ScopeName, tabId: string) => {
    const { tab, session } = this.getOwnedTab(s, tabId);
    return getTabCleanStatus(session, tab);
  };
  fillSecret(s: Wire.ScopeName, i: FillSecretInput) {
    assertScopeCapability(s, "fillSecret", this.rt.capabilityOverrides);
    const { tab, session } = this.getOwnedTab(s, i.tabId);
    return executeFillSecret({
      hostKind: this.hostKind,
      secretFill: this.rt.secretFill,
      adapter: this.rt.adapter,
      tab,
      session,
      input: i,
    });
  }
  usesAccessibilityRefs = (s: Wire.ScopeName, tabId: string) =>
    this.getOwnedTab(s, tabId).tab.accessibility !== null;
  async saveVideoPath(s: Wire.ScopeName, tabId: string) {
    const video = this.getUnlockedTab(
      s,
      tabId,
      "saveVideoPath",
    ).tab.page.video();
    if (video === null) return { videoPath: null };
    await this.closeTab(s, tabId);
    return { videoPath: await video.path() };
  }
  doctor = () =>
    runManagerDoctor({
      host: this.host,
      env: this.rt.env,
      adapter: this.rt.adapter,
      events: this.rt.events,
      ensureSharedBrowser: () => this.pool.ensureSharedBrowser(),
    });
  status = (scope: Wire.ScopeName = "local"): Promise<Fleet.DaemonStatus> =>
    readManagerStatus({
      host: this.host,
      startedAt: this.startedAt,
      startedMs: this.rt.startedMs,
      env: this.rt.env,
      xvfbDisplay: this.rt.xvfbDisplay,
      idpiMode: this.rt.idpiMode,
      pool: this.pool,
      events: this.rt.events,
      listProfiles: () => this.listProfiles(scope),
      listTabs: () => this.listTabs(scope),
      listSessions: () => this.listSessions(scope),
    });
  recordHeartbeat(scope: Wire.ScopeName, heartbeat: Fleet.HostHeartbeat) {
    assertScopeCapability(scope, "heartbeat", this.rt.capabilityOverrides);
    this.rt.heartbeats.set(heartbeat.host, heartbeat);
    return { ok: true };
  }
  async fleetOverview(scope: Wire.ScopeName): Promise<Fleet.FleetOverview> {
    assertScopeCapability(scope, "admin", this.rt.capabilityOverrides);
    return buildFleetOverview({
      local: await this.status(scope),
      hostKind: this.hostKind,
      heartbeats: this.rt.heartbeats,
    });
  }
}
