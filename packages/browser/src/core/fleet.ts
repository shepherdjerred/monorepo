import type {
  BrowserEvent,
  DaemonStatus,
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
import { PROTOCOL_VERSION } from "#protocol/paths.ts";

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
