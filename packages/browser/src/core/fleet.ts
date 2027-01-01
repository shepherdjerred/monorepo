import os from "node:os";
import type { Browser } from "patchright-core";
import { readDisplayEnv } from "#config";
import type {
  BrowserEvent,
  DaemonStatus,
  DoctorReport,
  ExtensionStatus,
  FleetHostSummary,
  FleetOverview,
  HostHeartbeat,
} from "#contract/fleet-schemas.ts";
import type {
  IdpiBlockMode,
  ProfileInfo,
  SessionInfo,
  TabInfo,
} from "#contract/schemas.ts";
import type { BrowserEngineAdapter } from "#engine/adapter.ts";
import { ChromiumAdapter } from "#engine/chromium.ts";
import { PROTOCOL_VERSION } from "#protocol/paths.ts";
import {
  type BrowserCapability,
  DEFAULT_NAVIGATION_POLICY,
  type NavigationPolicy,
} from "#security/policy.ts";
import { BrowserEnvironment, runBrowserDoctor } from "./doctor.ts";
import { EventLog } from "./event-log.ts";
import { ProfileStore } from "./profiles.ts";
import { SessionPool } from "./session-pool.ts";
import type {
  BrowserManagerOptions,
  ManagedTab,
  SecretFillConfig,
} from "./types.ts";

export async function runManagerDoctor(options: {
  readonly host: string;
  readonly env: BrowserEnvironment;
  readonly adapter: BrowserEngineAdapter;
  readonly events: EventLog;
  readonly ensureSharedBrowser: () => Promise<Browser>;
}): Promise<DoctorReport> {
  await options.env.refresh();
  const report = await runBrowserDoctor({
    host: options.host,
    binaryPath: options.env.binaryPath,
    binaryVersion: options.env.binaryVersion,
    extensions: options.env.cachedExtensions,
    adapter: options.adapter,
    ensureSharedBrowser: options.ensureSharedBrowser,
  });
  options.events.record({
    kind: "doctor_run",
    sessionId: null,
    profileName: null,
    agentId: null,
    url: null,
    detail: report.ok ? "doctor passed" : "doctor reported issues",
  });
  return report;
}

export function buildDaemonStatus(options: {
  readonly host: string;
  readonly startedAt: string;
  readonly startedMs: number;
  readonly chromiumPath: string | null;
  readonly chromiumVersion: string | null;
  readonly xvfbDisplay: string | null;
  readonly sharedPoolRunning: boolean;
  readonly idpiMode: IdpiBlockMode;
  readonly extensions: readonly ExtensionStatus[];
  readonly sessions: SessionInfo[];
  readonly profiles: ProfileInfo[];
  readonly tabs: TabInfo[];
  readonly recentEvents: readonly BrowserEvent[];
}): DaemonStatus {
  return {
    ok: true,
    host: options.host,
    platform: `${process.platform}/${process.arch}`,
    pid: process.pid,
    protocolVersion: PROTOCOL_VERSION,
    startedAt: options.startedAt,
    uptimeSeconds: Math.round((Date.now() - options.startedMs) / 1000),
    chromiumPath: options.chromiumPath,
    chromiumVersion: options.chromiumVersion,
    xvfbDisplay: options.xvfbDisplay,
    sharedPoolRunning: options.sharedPoolRunning,
    idpiMode: options.idpiMode,
    extensions: [...options.extensions],
    sessions: options.sessions,
    profiles: options.profiles,
    tabs: options.tabs,
    recentEvents: options.recentEvents.slice(-50),
  };
}

const HEARTBEAT_STALE_MS = 120_000;

export function buildFleetOverview(options: {
  readonly local: DaemonStatus;
  readonly hostKind: "cluster" | "workstation";
  readonly heartbeats: ReadonlyMap<string, HostHeartbeat>;
  readonly nowMs?: number | undefined;
}): FleetOverview {
  const nowMs = options.nowMs ?? Date.now();
  const { local } = options;
  const hosts: FleetHostSummary[] = [
    {
      host: local.host,
      kind: options.hostKind,
      platform: local.platform,
      online: true,
      stale: false,
      chromiumVersion: local.chromiumVersion,
      sharedPoolRunning: local.sharedPoolRunning,
      extensions: local.extensions,
      sessions: local.sessions,
      profiles: local.profiles,
      tabs: local.tabs,
      lastSeenAt: new Date(nowMs).toISOString(),
    },
  ];
  const combinedEvents: BrowserEvent[] = [...local.recentEvents];
  for (const hb of options.heartbeats.values()) {
    if (hb.host === local.host) continue;
    const reportedMs = Date.parse(hb.reportedAt);
    const stale =
      Number.isNaN(reportedMs) || nowMs - reportedMs > HEARTBEAT_STALE_MS;
    hosts.push({
      host: hb.host,
      kind: "workstation",
      platform: hb.platform,
      online: !stale,
      stale,
      chromiumVersion: hb.chromiumVersion,
      sharedPoolRunning: hb.sharedPoolRunning,
      extensions: hb.extensions,
      sessions: hb.sessions,
      profiles: hb.profiles,
      tabs: hb.tabs,
      lastSeenAt: hb.reportedAt,
    });
    combinedEvents.push(...hb.recentEvents);
  }
  combinedEvents.sort((a, b) => b.timestamp.localeCompare(a.timestamp));
  return {
    generatedAt: new Date(nowMs).toISOString(),
    hosts,
    recentEvents: combinedEvents.slice(0, 100),
  };
}

export async function readManagerStatus(params: {
  readonly host: string;
  readonly startedAt: string;
  readonly startedMs: number;
  readonly env: BrowserEnvironment;
  readonly xvfbDisplay: string | null;
  readonly idpiMode: IdpiBlockMode;
  readonly pool: SessionPool;
  readonly events: EventLog;
  readonly listProfiles: () => Promise<ProfileInfo[]>;
  readonly listTabs: () => Promise<TabInfo[]>;
  readonly listSessions: () => SessionInfo[];
}): Promise<DaemonStatus> {
  const [profiles, tabs] = await Promise.all([
    params.listProfiles(),
    params.listTabs(),
  ]);
  return buildDaemonStatus({
    host: params.host,
    startedAt: params.startedAt,
    startedMs: params.startedMs,
    chromiumPath: params.env.binaryPath,
    chromiumVersion: params.env.binaryVersion,
    xvfbDisplay: params.xvfbDisplay,
    sharedPoolRunning: params.pool.isSharedPoolRunning(),
    idpiMode: params.idpiMode,
    extensions: params.env.cachedExtensions,
    sessions: params.listSessions(),
    profiles,
    tabs,
    recentEvents: params.events.recent,
  });
}

export type ManagerRuntime = {
  readonly host: string;
  readonly hostKind: "cluster" | "workstation";
  readonly startedMs: number;
  readonly startedAt: string;
  readonly adapter: BrowserEngineAdapter;
  readonly env: BrowserEnvironment;
  readonly profilesDir: string;
  readonly extensionsDir: string;
  readonly recordingsDir: string;
  readonly idpiMode: IdpiBlockMode;
  readonly extraTrustedDomains: readonly string[];
  readonly navigationPolicy: NavigationPolicy;
  readonly capabilityOverrides:
    | Readonly<Partial<Record<BrowserCapability, boolean>>>
    | undefined;
  readonly secretFill: SecretFillConfig | undefined;
  readonly xvfbDisplay: string | null;
  readonly onActivity: (() => void) | undefined;
  readonly tabs: Map<string, ManagedTab>;
  readonly events: EventLog;
  readonly heartbeats: Map<string, HostHeartbeat>;
  readonly pool: SessionPool;
  readonly profiles: ProfileStore;
};

export function createManagerRuntime(
  options: BrowserManagerOptions,
): ManagerRuntime {
  const host = options.host ?? os.hostname();
  const startedMs = Date.now();
  const adapter =
    options.adapter ?? new ChromiumAdapter(options.navigationPolicy);
  const events = new EventLog(host);
  const env = new BrowserEnvironment(
    adapter,
    options.browsersDir,
    options.extensionsDir,
    options.extensionsManifestPath,
  );
  const tabs = new Map<string, ManagedTab>();
  const pool = createManagerPool({ options, adapter, env, events, tabs });
  const profiles = new ProfileStore({
    profilesDir: options.profilesDir,
    pool,
    capabilityOverrides: options.capabilityOverrides,
  });
  const useXvfb = options.useXvfbForStealth ?? false;
  return {
    host,
    hostKind: options.hostKind ?? "workstation",
    startedMs,
    startedAt: new Date(startedMs).toISOString(),
    adapter,
    env,
    profilesDir: options.profilesDir,
    extensionsDir: options.extensionsDir,
    recordingsDir: options.recordingsDir,
    idpiMode: options.idpiMode ?? "untrusted-external",
    extraTrustedDomains: options.extraTrustedDomains ?? [],
    navigationPolicy: options.navigationPolicy ?? DEFAULT_NAVIGATION_POLICY,
    capabilityOverrides: options.capabilityOverrides,
    secretFill: options.secretFill,
    xvfbDisplay: options.xvfbDisplay ?? (useXvfb ? readDisplayEnv() : null),
    onActivity: options.onActivity,
    tabs,
    events,
    heartbeats: new Map(),
    pool,
    profiles,
  };
}

export function createManagerPool(params: {
  readonly options: BrowserManagerOptions;
  readonly adapter: BrowserEngineAdapter;
  readonly env: BrowserEnvironment;
  readonly events: EventLog;
  readonly tabs: Map<string, ManagedTab>;
}): SessionPool {
  return new SessionPool({
    adapter: params.adapter,
    profilesDir: params.options.profilesDir,
    recordingsDir: params.options.recordingsDir,
    capabilityOverrides: params.options.capabilityOverrides,
    maxEphemeralContexts: params.options.maxEphemeralContexts ?? 16,
    maxPersistentBrowsers: params.options.maxPersistentBrowsers ?? 4,
    useXvfbForStealth: params.options.useXvfbForStealth ?? false,
    getBinaryPath: async () => {
      if (params.env.binaryPath === null) await params.env.refresh();
      return params.env.binaryPath;
    },
    getExtensionDirs: (want) => params.env.resolveExtensionDirs(want),
    recordEvent: (e) => {
      params.events.record(e);
    },
    touch: () => {
      params.options.onActivity?.();
    },
    tabs: params.tabs,
  });
}
