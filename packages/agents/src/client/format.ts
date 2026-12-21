import {
  AgentMetadataSchema,
  type AgentLink,
  type AgentProfile,
  type AgentRecord,
  type AgentSnapshot,
  type AgentStatus,
  type DiscoverHitKind,
  type WorktreeStatus,
} from "#shared/contract.ts";
import type { Severity } from "@shepherdjerred/console-ui";
import { z } from "zod";

const COCOA_EPOCH_SECONDS = 978_307_200;

const CURRENCY_FORMAT = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
});

const SHORT_TIME_FORMAT = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

const UnknownRecordSchema = z.record(z.string(), z.unknown());

export const AGENT_STATUS_LABEL: Readonly<Record<AgentStatus, string>> = {
  active: "Active",
  idle: "Idle",
  blocked: "Blocked",
  stale: "Stale",
  ended: "Ended",
};

export function statusSeverity(status: AgentStatus): Severity {
  switch (status) {
    case "active": {
      return "ok";
    }
    case "idle": {
      return "info";
    }
    case "blocked": {
      return "warning";
    }
    case "stale": {
      return "error";
    }
    case "ended": {
      return "unknown";
    }
  }
}

export function worktreeSeverity(
  status: WorktreeStatus,
  dirty: boolean,
): Severity {
  if (status === "removed") return "unknown";
  return dirty ? "warning" : "ok";
}

export function prioritySeverity(
  priority: string | null | undefined,
): Severity {
  if (priority === null || priority === undefined) return "unknown";
  switch (priority) {
    case "p0": {
      return "error";
    }
    case "p1": {
      return "warning";
    }
    case "p2": {
      return "info";
    }
    case "p3":
    case "p4": {
      return "ok";
    }
    default: {
      return "unknown";
    }
  }
}

export function readAgentWorktreeMeta(agent: AgentRecord): {
  readonly branch: string | null;
  readonly worktree: string | null;
} {
  const parsed = AgentMetadataSchema.safeParse(agent.metadata);
  return parsed.success
    ? {
        branch: parsed.data.branch ?? null,
        worktree: parsed.data.worktree ?? null,
      }
    : { branch: null, worktree: null };
}

export function machineKeyOf(agent: AgentRecord): string {
  const host = agent.hostname?.trim();
  if (host !== undefined && host.length > 0) return host;
  const machineId = agent.machineId?.trim();
  return machineId !== undefined && machineId.length > 0
    ? machineId
    : "cluster";
}

export function machineGroupOf(agent: AgentRecord): string {
  const host = machineKeyOf(agent).toLowerCase();
  if (host.includes("macbook")) return "macbook";
  if (host.includes("karpathy")) return "karpathy";
  if (
    host.includes("talos") ||
    host.includes("temporal") ||
    host.includes("cluster") ||
    agent.harness === "temporal"
  ) {
    return "cluster";
  }
  return host;
}

export function formatMachineGroupLabel(group: string): string {
  switch (group) {
    case "macbook": {
      return "MacBook";
    }
    case "karpathy": {
      return "Karpathy";
    }
    case "cluster": {
      return "Cluster";
    }
    default: {
      return group;
    }
  }
}

export function buildReachCommand(agent: AgentRecord): string {
  return `toolkit agent reach ${agent.key}`;
}

export function buildSendCommand(agent: AgentRecord): string {
  return agent.hcAddress !== null && agent.hcAddress.length > 0
    ? `hc send ${agent.hcAddress} "<message>"`
    : `toolkit agent send ${agent.key} "<message>"`;
}

export function cocoaToIso(seconds: number | null | undefined): string | null {
  return seconds === null || seconds === undefined || !Number.isFinite(seconds)
    ? null
    : new Date(
        Math.round((seconds + COCOA_EPOCH_SECONDS) * 1000),
      ).toISOString();
}

export function isCocoaTimestampFresh(
  expiresAt: number | null | undefined,
  nowMs: number = Date.now(),
): boolean {
  if (
    expiresAt === null ||
    expiresAt === undefined ||
    !Number.isFinite(expiresAt)
  ) {
    return false;
  }
  const cocoaNow = nowMs / 1000 - COCOA_EPOCH_SECONDS;
  return expiresAt > cocoaNow;
}

export function formatCurrency(value: number): string {
  return CURRENCY_FORMAT.format(value);
}

export function formatShortTime(iso: string | null | undefined): string {
  if (iso === null || iso === undefined || iso.length === 0) return "—";
  const parsed = new Date(iso);
  return Number.isNaN(parsed.getTime())
    ? iso
    : SHORT_TIME_FORMAT.format(parsed);
}

const PROVIDER_DISPLAY_NAMES = new Map<string, string>([
  ["claude-code", "Claude Code"],
  ["codex", "Codex"],
  ["antigravity", "Antigravity"],
  ["cursor", "Cursor"],
  ["grok", "Grok"],
  ["kimi", "Kimi"],
  ["muse", "Muse"],
  ["openai", "OpenAI"],
  ["anthropic", "Anthropic"],
]);

export function formatProviderName(provider: string): string {
  return PROVIDER_DISPLAY_NAMES.get(provider) ?? provider;
}

export type ProfileLinkCounts = {
  readonly issues: number;
  readonly incidents: number;
  readonly prs: number;
  readonly deliveries: number;
  readonly artifacts: number;
  readonly traces: number;
  readonly plans: number;
};

export function countProfileLinks(profile: AgentProfile): ProfileLinkCounts {
  let issues = 0;
  let incidents = 0;
  let prs = 0;
  let deliveries = 0;
  let artifacts = 0;
  let traces = 0;
  for (const link of profile.links) {
    switch (link.kind) {
      case "tracker_issue":
      case "forum_post": {
        issues += 1;
        break;
      }
      case "incident":
      case "alert": {
        incidents += 1;
        break;
      }
      case "pr": {
        prs += 1;
        break;
      }
      case "delivery": {
        deliveries += 1;
        break;
      }
      case "artifact": {
        artifacts += 1;
        break;
      }
      case "trace": {
        traces += 1;
        break;
      }
      case "commit":
      case "plan":
      case "report":
      case "session_archive": {
        break;
      }
    }
  }
  return {
    issues,
    incidents,
    prs,
    deliveries,
    artifacts,
    traces,
    plans: profile.plans.length,
  };
}

export type PrWithDeliveries = {
  readonly pr: AgentLink;
  readonly deliveries: readonly AgentLink[];
};

export type GroupedAgentLinks = {
  readonly issuesAndForum: readonly AgentLink[];
  readonly incidentsAndAlerts: readonly AgentLink[];
  readonly prsWithDeliveries: readonly PrWithDeliveries[];
  readonly standaloneDeliveries: readonly AgentLink[];
  readonly artifacts: readonly AgentLink[];
  readonly traces: readonly AgentLink[];
  readonly other: readonly AgentLink[];
};

export function groupAgentLinks(
  links: readonly AgentLink[],
): GroupedAgentLinks {
  const issuesAndForum: AgentLink[] = [];
  const incidentsAndAlerts: AgentLink[] = [];
  const prs: AgentLink[] = [];
  const deliveries: AgentLink[] = [];
  const artifacts: AgentLink[] = [];
  const traces: AgentLink[] = [];
  const other: AgentLink[] = [];

  for (const link of links) {
    switch (link.kind) {
      case "tracker_issue":
      case "forum_post": {
        issuesAndForum.push(link);
        break;
      }
      case "incident":
      case "alert": {
        incidentsAndAlerts.push(link);
        break;
      }
      case "pr": {
        prs.push(link);
        break;
      }
      case "delivery": {
        deliveries.push(link);
        break;
      }
      case "artifact": {
        artifacts.push(link);
        break;
      }
      case "trace": {
        traces.push(link);
        break;
      }
      case "commit":
      case "plan":
      case "report":
      case "session_archive": {
        other.push(link);
        break;
      }
    }
  }

  const deliveriesByParent = new Map<string, AgentLink[]>();
  const prIds = new Set(prs.map((pr) => pr.id));
  const standaloneDeliveries: AgentLink[] = [];

  for (const delivery of deliveries) {
    if (delivery.viaLinkId !== null && prIds.has(delivery.viaLinkId)) {
      const bucket = deliveriesByParent.get(delivery.viaLinkId) ?? [];
      bucket.push(delivery);
      deliveriesByParent.set(delivery.viaLinkId, bucket);
    } else {
      standaloneDeliveries.push(delivery);
    }
  }

  const prsWithDeliveries: PrWithDeliveries[] = prs.map((pr) => ({
    pr,
    deliveries: deliveriesByParent.get(pr.id) ?? [],
  }));

  return {
    issuesAndForum,
    incidentsAndAlerts,
    prsWithDeliveries,
    standaloneDeliveries,
    artifacts,
    traces,
    other,
  };
}

export const DISCOVER_CATEGORY_ORDER: readonly DiscoverHitKind[] = [
  "active_agent",
  "historical_agent",
  "link",
  "plan",
  "worktree",
  "transcript",
];

export const DISCOVER_CATEGORY_LABEL: Readonly<
  Record<DiscoverHitKind, string>
> = {
  active_agent: "Active agents",
  historical_agent: "Historical agents",
  link: "Linked issues, PRs & deliveries",
  plan: "Preserved plans",
  worktree: "Worktrees",
  transcript: "Archived transcripts",
};

export function snapshotEventLabel(
  eventKind: AgentSnapshot["eventKind"],
): string {
  switch (eventKind) {
    case "registered": {
      return "Registered";
    }
    case "status_changed": {
      return "Status changed";
    }
    case "state_changed": {
      return "State changed";
    }
    case "metadata_changed": {
      return "Metadata changed";
    }
    case "ended": {
      return "Ended";
    }
    case "stale": {
      return "Marked stale";
    }
  }
}

export function snapshotEventSeverity(
  eventKind: AgentSnapshot["eventKind"],
): Severity {
  switch (eventKind) {
    case "registered": {
      return "ok";
    }
    case "status_changed":
    case "state_changed":
    case "metadata_changed": {
      return "info";
    }
    case "stale": {
      return "error";
    }
    case "ended": {
      return "unknown";
    }
  }
}

function stringifyScalar(value: unknown): string {
  if (value === null || value === undefined) return "none";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  return JSON.stringify(value);
}

export function describeSnapshotChanges(snapshot: AgentSnapshot): string[] {
  const lines: string[] = [];
  const parsedChanges = UnknownRecordSchema.safeParse(
    snapshot.payload["changes"],
  );
  if (parsedChanges.success) {
    for (const [field, diff] of Object.entries(parsedChanges.data)) {
      const parsedDiff = UnknownRecordSchema.safeParse(diff);
      const line =
        parsedDiff.success &&
        ("before" in parsedDiff.data || "after" in parsedDiff.data)
          ? `${field}: ${stringifyScalar(parsedDiff.data["before"])} → ${stringifyScalar(parsedDiff.data["after"])}`
          : parsedDiff.success &&
              ("from" in parsedDiff.data || "to" in parsedDiff.data)
            ? `${field}: ${stringifyScalar(parsedDiff.data["from"])} → ${stringifyScalar(parsedDiff.data["to"])}`
            : `${field}: ${stringifyScalar(diff)}`;
      lines.push(line);
    }
  }
  const exitReason = snapshot.payload["exitReason"];
  if (typeof exitReason === "string" && exitReason.length > 0) {
    lines.push(`exitReason: ${exitReason}`);
  }
  const staleAfter = snapshot.payload["staleAfterSeconds"];
  if (typeof staleAfter === "number") {
    lines.push(`stale after ${String(staleAfter)}s`);
  }
  return lines;
}
