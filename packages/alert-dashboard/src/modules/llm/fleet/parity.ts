/** Turns fleet reports into matrix cells: what each host runs, and how lately. */
import type {
  MatrixStatus,
  StatusMatrixCell,
} from "@shepherdjerred/console-ui";
import { Temporal } from "@js-temporal/polyfill";

import { age } from "#client/time.ts";
import { formatInt } from "#modules/llm/presentation.ts";
import type { FleetHost } from "#modules/llm/reports/schema.ts";

export const HARNESSES = [
  { key: "claude", label: "Claude" },
  { key: "codex", label: "Codex" },
  { key: "agy", label: "AGY" },
  { key: "grok", label: "Grok" },
  { key: "muse", label: "Muse" },
  { key: "hermes", label: "Hermes" },
] as const;
const HARNESS_KEYS: ReadonlySet<string> = new Set(
  HARNESSES.map(({ key }) => key),
);

/** Listed even when silent, because silence is what this page looks for. */
const WORKSTATIONS = ["macbook", "karpathy", "desktop", "jobs"] as const;

/** A workstation reports often; a day without one means that it stopped. */
const SILENT_HOURS = 24;
const CA_WARNING_DAYS = 30;

export function withExpectedHosts(hosts: readonly FleetHost[]): FleetHost[] {
  const known = new Set(hosts.map(({ host }) => host));
  return [
    ...hosts,
    ...WORKSTATIONS.filter((host) => !known.has(host)).map((host) => ({
      host,
      heartbeat: null,
      harnesses: [],
    })),
  ].toSorted((left, right) => left.host.localeCompare(right.host));
}

type Harness = FleetHost["harnesses"][number];

/** A harness can use several providers; the newest use speaks for all. */
function harnessUse(host: FleetHost, harness: string) {
  const rows = host.harnesses.filter(({ caller }) => caller === harness);
  const newest = rows
    .map((row) => row.last_seen_at)
    .toSorted((left, right) =>
      Temporal.Instant.compare(
        Temporal.Instant.from(right),
        Temporal.Instant.from(left),
      ),
    )[0];
  return newest === undefined
    ? null
    : {
        lastSeenAt: newest,
        requests: rows.reduce((total, row) => total + row.request_count, 0),
      };
}

/** Callers with subscription traffic that the matrix has no column for. */
export function otherCallers(host: FleetHost): string[] {
  return [
    ...new Set(
      host.harnesses
        .map(({ caller }: Harness) => caller)
        .filter((caller) => !HARNESS_KEYS.has(caller)),
    ),
  ];
}

export function harnessCell(
  host: FleetHost,
  harness: string,
): StatusMatrixCell {
  const use = harnessUse(host, harness);
  if (use !== null) {
    return {
      status: "ok",
      label: age(use.lastSeenAt),
      detail: `${formatInt(use.requests)} requests in 30 days`,
    };
  }
  if (host.heartbeat === null) {
    return {
      status: "missing",
      label: "Unknown",
      detail: "No traffic, and the host does not report what it has installed",
    };
  }
  return host.heartbeat.installed_clis.includes(harness)
    ? {
        status: "warning",
        label: "No traffic",
        detail: "Installed, but nothing came through the gateway in 30 days",
      }
    : { status: "missing", label: "Not installed" };
}

function isSilent(host: FleetHost, now: Temporal.Instant): boolean {
  const seen = host.heartbeat?.last_seen_at;
  return (
    seen === undefined ||
    now.since(Temporal.Instant.from(seen)).total("hours") > SILENT_HOURS
  );
}

/** What a silent host said last is dated, and vouches for nothing today. */
function asOfReport(
  host: FleetHost,
  now: Temporal.Instant,
  cell: StatusMatrixCell,
): StatusMatrixCell {
  if (host.heartbeat === null || !isSilent(host, now)) return cell;
  return {
    status: "unknown",
    label: `${cell.label ?? ""}, ${age(host.heartbeat.last_seen_at)}`,
    detail: "Last known value; the host has been silent for over 24 hours",
    stale: true,
  };
}

export function reportCell(
  host: FleetHost,
  now: Temporal.Instant,
): StatusMatrixCell {
  const seen = host.heartbeat?.last_seen_at;
  if (seen === undefined) {
    return {
      status: "missing",
      label: "Never",
      detail: "toolkit has not reported from this host",
    };
  }
  return {
    status: isSilent(host, now) ? "warning" : "ok",
    label: age(seen),
  };
}

export function proxyCell(
  host: FleetHost,
  now: Temporal.Instant,
): StatusMatrixCell {
  if (host.heartbeat === null) return { status: "missing", label: "Unknown" };
  return asOfReport(
    host,
    now,
    host.heartbeat.proxy_enabled
      ? { status: "ok", label: "On" }
      : {
          status: "error",
          label: "Off",
          detail: "Harnesses call their providers directly",
        },
  );
}

function caDaysLeft(host: FleetHost, now: Temporal.Instant): number | null {
  const until = host.heartbeat?.ca_not_after;
  return until == null
    ? null
    : Math.floor(
        now.until(Temporal.Instant.from(until)).total({
          unit: "days",
          relativeTo: now.toZonedDateTimeISO("UTC"),
        }),
      );
}

function caStatus(days: number): MatrixStatus {
  if (days < 0) return "error";
  return days < CA_WARNING_DAYS ? "warning" : "ok";
}

export function caCell(
  host: FleetHost,
  now: Temporal.Instant,
): StatusMatrixCell {
  if (host.heartbeat === null) return { status: "missing", label: "Unknown" };
  const days = caDaysLeft(host, now);
  if (days === null) {
    return asOfReport(host, now, {
      status: "missing",
      label: "None",
      detail: "The host reports no gateway certificate",
    });
  }
  return asOfReport(host, now, {
    status: caStatus(days),
    label: days < 0 ? "Expired" : `${formatInt(days)} days left`,
  });
}

/**
 * The version that most reporting hosts run, or the newest report's on a tie.
 * Versions are not compared by size: a build may be named by its commit.
 */
export function commonVersion(
  hosts: readonly FleetHost[],
  now: Temporal.Instant,
): string | null {
  const beats = hosts
    .filter((host) => !isSilent(host, now))
    .flatMap(({ heartbeat }) => (heartbeat === null ? [] : [heartbeat]))
    .toSorted((left, right) =>
      Temporal.Instant.compare(
        Temporal.Instant.from(right.last_seen_at),
        Temporal.Instant.from(left.last_seen_at),
      ),
    );
  const counts = new Map<string, number>();
  for (const { toolkit_version: version } of beats) {
    counts.set(version, (counts.get(version) ?? 0) + 1);
  }
  return (
    [...counts].toSorted(([, left], [, right]) => right - left)[0]?.[0] ?? null
  );
}

export function versionCell(
  host: FleetHost,
  common: string | null,
  now: Temporal.Instant,
): StatusMatrixCell {
  const version = host.heartbeat?.toolkit_version;
  if (version === undefined) return { status: "missing", label: "Unknown" };
  return asOfReport(
    host,
    now,
    version === common
      ? { status: "ok", label: version }
      : {
          status: "warning",
          label: version,
          detail: `Other hosts run ${common ?? "another version"}`,
        },
  );
}

/** Setup is counted for the hosts that still report; the rest are unknown. */
export function fleetCounts(
  hosts: readonly FleetHost[],
  now: Temporal.Instant,
) {
  const reporting = hosts.filter((host) => !isSilent(host, now));
  const common = commonVersion(hosts, now);
  return {
    hosts: hosts.length,
    reporting: reporting.length,
    unknown: hosts.length - reporting.length,
    proxied: reporting.filter((host) => host.heartbeat?.proxy_enabled === true)
      .length,
    expiring: reporting.filter((host) => {
      const days = caDaysLeft(host, now);
      return days !== null && caStatus(days) !== "ok";
    }).length,
    outOfStep: reporting.filter(
      (host) => host.heartbeat?.toolkit_version !== common,
    ).length,
  };
}
