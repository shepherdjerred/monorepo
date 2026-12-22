import type { AgentEnvelope } from "@shepherdjerred/agent-identity/schema";
import type { BackfillReport } from "#lib/agent/backfill.ts";
import type {
  AgentOrphansOutput,
  AgentOwnership,
} from "@shepherdjerred/agent-identity/ownership-contract";
import type {
  AgentLink,
  AgentPlanContentOutput,
  AgentProfile,
  AgentRecord,
  AgentTranscriptOutput,
  DiscoverHit,
} from "@shepherdjerred/agent-identity/registry-contract";

export function renderTable(rows: readonly (readonly string[])[]): string {
  const widths = rows[0]?.map((_cell, col) =>
    Math.max(...rows.map((row) => (row[col] ?? "").length)),
  );
  return rows
    .map((row) =>
      row
        .map((cell, col) =>
          col === row.length - 1 ? cell : cell.padEnd(widths?.[col] ?? 0),
        )
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

function shortTime(iso: string | null | undefined): string {
  return iso === null || iso === undefined
    ? "-"
    : iso.slice(0, 19).replace("T", " ");
}

function nonEmptyText(value: string | null | undefined): string | null {
  return value !== undefined && value !== null && value.length > 0
    ? value
    : null;
}

export function formatWhoami(agent: AgentEnvelope): string {
  const m = agent.metadata;
  const harnessLabel = [m.harness, m.harnessVersion].filter(Boolean).join(" ");
  const herdrSpace = [m.herdrSpaceName, m.herdrSpace].filter(Boolean).join(" ");
  const herdrTab = [m.herdrTabName, m.herdrTab].filter(Boolean).join(" ");
  const host = nonEmptyText(m.hostname);
  const machine = nonEmptyText(m.machineId);
  const hostSuffix =
    host === null || machine === null || host === machine ? "" : ` (${host})`;
  const lines: string[] = [
    `Key:          ${agent.key}`,
    `Kind:         ${agent.kind} (${agent.name})`,
    `Machine:      ${m.machineId ?? m.hostname ?? "-"}${hostSuffix}`,
    `Harness:      ${harnessLabel || "-"}`,
    `Model:        ${m.model ?? "-"}${m.effort === undefined ? "" : ` (effort: ${m.effort})`}`,
    `Session file: ${m.sessionFile ?? "-"}`,
    `Herdr:        ${m.hcAddress ?? m.hcTerminal ?? "-"}${herdrSpace.length > 0 ? ` · space ${herdrSpace}` : ""}${herdrTab.length > 0 ? ` · tab ${herdrTab}` : ""}`,
    `Worktree:     ${m.worktree ?? m.cwd ?? "-"}${m.branch === undefined ? "" : ` (${m.branch})`}`,
  ];
  if (m.plan !== undefined) lines.push(`Plan:         ${m.plan}`);
  return lines.join("\n");
}

export function formatAgentList(items: readonly AgentRecord[]): string {
  if (items.length === 0) return "No agents found.";
  return renderTable([
    ["KEY", "STATUS", "MACHINE", "HARNESS", "MODEL", "ADDRESS", "LAST SEEN"],
    ...items.map((agent) => [
      agent.key,
      agent.status,
      agent.machineId ?? agent.hostname ?? "-",
      [agent.harness, agent.harnessVersion].filter(Boolean).join("@") || "-",
      agent.model ?? "-",
      agent.hcAddress ?? agent.hcTerminal ?? "-",
      shortTime(agent.lastHeartbeatAt),
    ]),
  ]);
}

export function formatDiscoverHits(
  query: string,
  hits: readonly DiscoverHit[],
): string {
  if (hits.length === 0) return `No matches for "${query}".`;
  return hits
    .map((hit) => {
      const head = `[${hit.kind}] ${hit.title}${hit.agentKey === null ? "" : ` · ${hit.agentKey}`}`;
      const sub = [hit.subtitle, hit.ref, hit.url].filter(Boolean).join(" · ");
      const excerpt =
        hit.excerpt === null
          ? ""
          : `\n  ${hit.excerpt.replaceAll(/\s+/gu, " ")}`;
      return sub.length === 0
        ? `${head}${excerpt}`
        : `${head}\n  ${sub}${excerpt}`;
    })
    .join("\n\n");
}

function formatHerdrSummary(agent: AgentRecord): string {
  const addr = agent.hcAddress ?? agent.hcTerminal ?? "-";
  const space =
    nonEmptyText(agent.herdrSpaceName) ?? nonEmptyText(agent.herdrSpace);
  const tab = nonEmptyText(agent.herdrTabName) ?? nonEmptyText(agent.herdrTab);
  return `${addr}${space === null ? "" : ` · space ${space}`}${tab === null ? "" : ` · tab ${tab}`}`;
}

function formatProfileHeader(agent: AgentRecord): string[] {
  const harness = [agent.harness, agent.harnessVersion]
    .filter(Boolean)
    .join(" ");
  const platform = agent.platform === null ? "" : ` (${agent.platform})`;
  const effort = agent.effort === null ? "" : ` · effort ${agent.effort}`;
  const sessionFile =
    agent.sessionFile === null ? "" : ` (${agent.sessionFile})`;
  const ended =
    agent.endedAt === null ? "" : ` · ended ${shortTime(agent.endedAt)}`;
  return [
    `${agent.key}  [${agent.status}]`,
    `  Name/Kind:  ${agent.name} (${agent.kind})`,
    `  Machine:    ${agent.machineId ?? agent.hostname ?? "-"}${platform}`,
    `  Harness:    ${harness || "-"}`,
    `  Model:      ${agent.model ?? "-"}${effort}`,
    `  Herdr:      ${formatHerdrSummary(agent)}`,
    `  Session:    ${agent.sessionId ?? "-"}${sessionFile}`,
    `  Timestamps: started ${shortTime(agent.startedAt)} · heartbeat ${shortTime(agent.lastHeartbeatAt)}${ended}`,
  ];
}

function formatWorktreesSection(
  worktrees: AgentProfile["worktrees"],
): string[] {
  if (worktrees.length === 0) return [];
  return [
    "",
    "Worktrees:",
    ...worktrees.map((wt) => {
      const branch = wt.branch === null ? "" : ` (${wt.branch})`;
      return `  [${wt.status}] ${wt.hostname}:${wt.path}${branch}${wt.dirty ? " *dirty*" : ""}`;
    }),
  ];
}

function formatLinksSection(links: AgentProfile["links"]): string[] {
  if (links.length === 0) return [];
  return [
    "",
    "Links:",
    ...links.map((link) => {
      const title = link.title === null ? "" : ` — ${link.title}`;
      const url = link.url === null ? "" : ` (${link.url})`;
      return `  [${link.kind}:${link.role}] ${link.refId}${title}${url}`;
    }),
  ];
}

function formatPlansSection(plans: AgentProfile["plans"]): string[] {
  if (plans.length === 0) return [];
  return [
    "",
    "Plans:",
    ...plans.map(
      (plan) =>
        `  ${plan.title} · ${plan.sourcePath} (${String(plan.bytes)} B, ${plan.id})`,
    ),
  ];
}

function formatChildrenSection(children: AgentProfile["children"]): string[] {
  if (children.length === 0) return [];
  return [
    "",
    "Child agents:",
    ...children.map(
      (child) => `  ${child.key} [${child.status}] (${child.harness ?? "-"})`,
    ),
  ];
}

function formatProfileSections(profile: AgentProfile): string[] {
  return [
    ...formatWorktreesSection(profile.worktrees),
    ...formatLinksSection(profile.links),
    ...formatPlansSection(profile.plans),
    ...formatChildrenSection(profile.children),
  ];
}

export function formatAgentProfile(
  profile: AgentProfile,
  extra?: {
    readonly transcript?: AgentTranscriptOutput | undefined;
    readonly planContents?: readonly AgentPlanContentOutput[] | undefined;
  },
): string {
  const lines = [
    ...formatProfileHeader(profile.agent),
    ...formatProfileSections(profile),
  ];
  if (extra?.transcript !== undefined) {
    lines.push("", "Transcript:", formatTranscript(extra.transcript));
  }
  for (const item of extra?.planContents ?? []) {
    lines.push("", `--- Plan: ${item.plan.title} ---`, item.content.trimEnd());
  }
  return lines.join("\n");
}

export function formatTranscript(
  transcript: AgentTranscriptOutput,
  tail?: number,
): string {
  if (!transcript.found) {
    return transcript.warnings.length > 0
      ? `No transcript found (${transcript.warnings.join("; ")}).`
      : "No transcript found.";
  }
  const messages =
    tail !== undefined && tail > 0
      ? transcript.messages.slice(-tail)
      : transcript.messages;
  const header =
    transcript.session === null
      ? `Transcript (${String(messages.length)}/${String(transcript.totalMessages)} messages):`
      : `${transcript.session.title} (${transcript.session.source}:${transcript.session.sourceId}, ${String(messages.length)}/${String(transcript.totalMessages)} messages):`;
  const turns = messages.map((msg) => {
    const tool = nonEmptyText(msg.toolName);
    const ts = nonEmptyText(msg.timestamp);
    const label = [
      msg.role,
      tool === null ? null : `(${tool})`,
      ts === null ? null : shortTime(ts),
    ]
      .flatMap((part) => (part === null ? [] : [part]))
      .join(" ");
    return `[${label}]\n${msg.text}`;
  });
  return [header, ...turns].join("\n\n");
}

export function formatLinks(links: readonly AgentLink[]): string {
  if (links.length === 0) return "No links recorded.";
  return renderTable([
    ["KIND", "ROLE", "REF", "TITLE", "URL"],
    ...links.map((link) => [
      link.kind,
      link.role,
      link.refId,
      link.title ?? "-",
      link.url ?? "-",
    ]),
  ]);
}

export function formatOwnership(result: AgentOwnership): string {
  const childText =
    result.children.length === 0
      ? "-"
      : result.children
          .map((child) => `${child.key} (${child.status})`)
          .join(", ");
  const lines = [
    `Agent:    ${result.agent.key} (${result.agent.status})`,
    `Root:     ${result.root.key} (${result.root.status}${result.rootLive ? ", live" : ""})`,
    `Children: ${childText}`,
  ];
  if (result.worktrees.length === 0) {
    lines.push("Worktrees: -");
  } else {
    lines.push(
      "Worktrees:",
      renderTable([
        ["AGENT", "HOST", "PATH", "STATUS"],
        ...result.worktrees.map((worktree) => [
          worktree.agentKey,
          worktree.hostname,
          worktree.path,
          worktree.status,
        ]),
      ]),
    );
  }
  if (result.links.length === 0) {
    lines.push("Links: -");
  } else {
    lines.push(
      "Links:",
      renderTable([
        ["AGENT", "KIND", "REF", "TITLE"],
        ...result.links.map((link) => [
          link.agentKey,
          link.kind,
          link.refId,
          link.title ?? "-",
        ]),
      ]),
    );
  }
  return lines.join("\n");
}

export function formatOrphans(result: AgentOrphansOutput): string {
  if (result.kind === "worktree") {
    if (result.items.length === 0) return "No orphan worktrees.";
    return renderTable([
      ["PATH", "HOST", "MACHINE", "AGENT", "ROOT", "ROOT STATUS"],
      ...result.items.map((item) => [
        item.path,
        item.hostname,
        item.machineId ?? "-",
        item.agentKey,
        item.rootKey,
        item.rootStatus,
      ]),
    ]);
  }
  if (result.items.length === 0) return "No orphan pull requests.";
  return renderTable([
    ["PR", "TITLE", "STATUS", "AGENTS", "ROOTS"],
    ...result.items.map((item) => [
      item.refId,
      item.title ?? "-",
      item.status ?? "-",
      item.agentKeys.join(","),
      item.rootKeys.join(","),
    ]),
  ]);
}

export function formatBackfillReport(report: BackfillReport): string {
  const mode = report.dryRun ? "Backfill dry-run" : "Backfill complete";
  const lines = [
    `${mode}: ${String(report.agentsRegistered)} agents, ${String(report.linksUpserted)} links`,
    `Sources: ${String(report.sources.trackerActors)} actors, ${String(report.sources.trackerIssues)} issues, ${String(report.sources.forumPosts)} forum posts, ${String(report.sources.incidents)} incidents, ${String(report.sources.artifacts)} artifacts`,
  ];
  for (const warning of report.warnings) lines.push(`Warning: ${warning}`);
  return lines.join("\n");
}
