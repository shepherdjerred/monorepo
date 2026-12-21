import { parseArgs } from "node:util";
import { createAgentsClient } from "#lib/agent/client-config.ts";
import {
  agentDaemonLaunchAgent,
  DEFAULT_AGENT_DAEMON_INTERVAL_SEC,
  runAgentDaemonLoop,
  runAgentDaemonOnce,
} from "#lib/agent/daemon.ts";
import { HerdrClient } from "#lib/agent/herdr.ts";
import {
  runIdentityHook,
  type IdentityHookEvent,
} from "#lib/agent/identity-hook.ts";
import { defaultAgentReporterPaths } from "#lib/agent/state.ts";
import {
  assertDarwin,
  installLaunchAgentJob,
  launchAgentJobStatus,
  uninstallLaunchAgentJob,
} from "#lib/launchd.ts";
import { required } from "./tracker/options.ts";
import {
  formatAgentList,
  formatAgentProfile,
  formatBackfillReport,
  formatDiscoverHits,
  formatLinks,
  formatTranscript,
  formatWhoami,
} from "./agent-format.ts";
import {
  agentDiscover,
  agentLinkAdd,
  agentLinkList,
  agentList,
  agentPlan,
  agentShow,
  agentTranscript,
  detectCurrentAgent,
  runLiveBackfill,
} from "./agent-ops.ts";

export const AGENT_HELP = `toolkit agent <COMMAND> [ARGS...] [OPTIONS]

Central Agent Registry CLI: inspect identity, discover active & historical
agents, read archived transcripts/plans, manage links, reach/message agents
via Herdr, run the host agent daemon, and handle harness identity hooks.

Commands:
  whoami [--json]                        Show detected agent identity, Herdr & git context
  ls [--active] [--machine M] [--harness H] [--limit N] [--json]
                                         List agents from packages/agents
  discover <QUERY> [--active] [--limit N] [--json]
                                         Search agents, transcripts, plans, worktrees & links
  show <TARGET> [--transcript] [--plans] [--json]
                                         Resolve target and render full agent profile card
  inspect <TARGET> [--json]              Resolve target, ownership, and live local usage
  priority <list|get|set|clear> [ARGS] [--json]
                                         Read or update Herdr terminal priorities in packages/agents
  transcript <TARGET> [--tail N] [--json]
                                         Fetch session transcript turns
  usage [LOCAL_TERMINAL...] [--json]      Read per-session usage for live Herdr terminals on this host
  plan <TARGET> [--json]                 Fetch preserved plan markdown
  ownership <KEY> [--json]               Show root, children, worktrees, and links
  orphans --kind worktree|pr [--limit N] [--json]
                                         List worktrees or PR links with no live root
  reach <TARGET> [--to KEY|ADDR] [--json]
                                         Resolve target (packages/agents, fallback Tracker) & probe hc
  send <TARGET> <MESSAGE> [OPTIONS]      Deliver via hc send (issue/forum fallback preserved)
  link add <KIND> <REF> [--role R] [--title T] [--url U] [--plan PATH] [--json]
                                         Register a link (and optional local plan for sync)
  link ls [TARGET] [--json]              List links for current or target agent
  daemon install|uninstall|status|run [--once] [--interval-sec 20] [--json]
                                         Manage the com.jerred.agent-reporter host daemon
  identity-hook <claude-code|cursor|codex> [--event start|end] [--local-only]
                                         Native harness identity hook (JSON on stdin)
  resume-report --pid PID --name WRAPPER [-- AGENT_ARGS... | --windows-wrapper]
                                         Keep hc's OSC 7577 resume record current for a running
                                         agent (Windows wrapper supplies JSON argv on stdin)
  backfill [--dry-run] [--limit N] [--json]
                                         Backfill Tracker, Incidents & Artifacts into packages/agents

Targets:
  AI-123 | FM-45 | INC-12 | PR#450 | owner/repo#450
  claude-code:<session> | karpathy/t5d | /path/to/worktree

Common options:
  --json                 Compact JSON output
  --agents-url URL       Override AGENTS_API_URL (default https://agents.tailnet-1a49.ts.net)
  --url URL              Override Tracker URL (reach/send/backfill)
  --actor-key KEY --actor-kind KIND --actor-name NAME
`;

function parseOptionalInt(
  raw: string | undefined,
  flag: string,
): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error(`${flag} must be a positive integer`);
  }
  return parsed;
}

export async function handleWhoamiSubcommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "actor-key": { type: "string" },
      "actor-kind": { type: "string" },
      "actor-name": { type: "string" },
    },
  });
  const agent = await detectCurrentAgent(values);
  console.log(values.json ? JSON.stringify(agent) : formatWhoami(agent));
}

export async function handleUsageSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: { json: { type: "boolean", default: false } },
  });
  const { readAgentUsage } = await import("#lib/agent/usage.ts");
  const result = await readAgentUsage(positionals);
  console.log(
    JSON.stringify(
      result,
      (key, value: unknown) => (key === "sessionId" ? undefined : value),
      values.json ? undefined : 2,
    ),
  );
}

export async function handleListSubcommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      active: { type: "boolean", default: false },
      machine: { type: "string" },
      harness: { type: "string" },
      limit: { type: "string" },
      "agents-url": { type: "string" },
    },
  });
  const client = await createAgentsClient({ baseUrl: values["agents-url"] });
  const result = await agentList(client, {
    active: values.active,
    machine: values.machine,
    harness: values.harness,
    limit: parseOptionalInt(values.limit, "--limit"),
  });
  console.log(
    values.json ? JSON.stringify(result) : formatAgentList(result.items),
  );
}

export async function handleDiscoverSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      active: { type: "boolean", default: false },
      limit: { type: "string" },
      "agents-url": { type: "string" },
    },
  });
  const query = required(positionals.join(" ").trim() || undefined, "Query");
  const client = await createAgentsClient({ baseUrl: values["agents-url"] });
  const result = await agentDiscover(client, query, {
    active: values.active,
    limit: parseOptionalInt(values.limit, "--limit"),
  });
  console.log(
    values.json
      ? JSON.stringify(result)
      : formatDiscoverHits(result.query, result.hits),
  );
}

export async function handleShowSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      transcript: { type: "boolean", default: false },
      plans: { type: "boolean", default: false },
      "agents-url": { type: "string" },
    },
  });
  const target = required(positionals[0], "Target");
  const client = await createAgentsClient({ baseUrl: values["agents-url"] });
  const result = await agentShow(client, target, {
    transcript: values.transcript,
    plans: values.plans,
  });
  console.log(
    values.json
      ? JSON.stringify(result)
      : formatAgentProfile(result.profile, {
          transcript: result.transcript,
          planContents: result.planContents,
        }),
  );
}

export async function handleTranscriptSubcommand(
  args: string[],
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      tail: { type: "string" },
      "agents-url": { type: "string" },
    },
  });
  const target = required(positionals[0], "Target");
  const tail = parseOptionalInt(values.tail, "--tail");
  const client = await createAgentsClient({ baseUrl: values["agents-url"] });
  const result = await agentTranscript(client, target, { tail });
  console.log(
    values.json ? JSON.stringify(result) : formatTranscript(result, tail),
  );
}

export async function handlePlanSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "agents-url": { type: "string" },
    },
  });
  const target = required(positionals[0], "Target");
  const client = await createAgentsClient({ baseUrl: values["agents-url"] });
  const result = await agentPlan(client, target);
  console.log(values.json ? JSON.stringify(result) : result.content);
}

export async function handleLinkSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "agents-url": { type: "string" },
      role: { type: "string" },
      title: { type: "string" },
      url: { type: "string" },
      plan: { type: "string" },
      "agent-key": { type: "string" },
      "actor-key": { type: "string" },
      "actor-kind": { type: "string" },
      "actor-name": { type: "string" },
    },
  });
  const sub = required(positionals[0], "link subcommand (add | ls)");
  const client = await createAgentsClient({ baseUrl: values["agents-url"] });

  if (sub === "add") {
    const kind = required(positionals[1], "Link kind");
    const refId = required(positionals[2], "Link reference ID");
    const agent =
      values["agent-key"] === undefined
        ? await detectCurrentAgent(values)
        : undefined;
    const result = await agentLinkAdd(client, {
      kind,
      refId,
      role: values.role,
      title: values.title,
      url: values.url,
      planPath: values.plan,
      agent,
      agentKey: values["agent-key"],
    });
    const text = `Linked ${kind}:${refId} to ${result.agentKey} (${String(result.linksAdded)} link(s))${result.planRecorded === null ? "" : `; recorded plan ${result.planRecorded}`}`;
    console.log(values.json ? JSON.stringify(result) : text);
    return;
  }

  if (sub === "ls" || sub === "list") {
    let target = positionals[1];
    if (target === undefined) {
      const current = await detectCurrentAgent(values);
      target = current.key;
    }
    const result = await agentLinkList(client, target);
    console.log(
      values.json ? JSON.stringify(result) : formatLinks(result.links),
    );
    return;
  }

  throw new Error(`Unknown agent link subcommand: ${sub}`);
}

async function runDaemonAction(options: {
  readonly agentsUrl: string | undefined;
  readonly once: boolean;
  readonly json: boolean;
  readonly intervalSec: number;
  readonly paths: ReturnType<typeof defaultAgentReporterPaths>;
}): Promise<void> {
  const client = await createAgentsClient({ baseUrl: options.agentsUrl });
  const deps = { herdr: new HerdrClient(), client, paths: options.paths };
  if (options.once) {
    const report = await runAgentDaemonOnce(deps);
    console.log(
      options.json
        ? JSON.stringify(report)
        : `agent-reporter tick: ${String(report.terminalsScanned)} terminals scanned, ${String(report.entriesSent)} reported, ${String(report.vanishedCount)} vanished`,
    );
    return;
  }
  await runAgentDaemonLoop(deps, {
    intervalSec: options.intervalSec,
    onError: (error) => {
      console.error(
        `agent-reporter tick error: ${error instanceof Error ? error.message : String(error)}`,
      );
    },
  });
}

export async function handleDaemonSubcommand(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      once: { type: "boolean", default: false },
      "interval-sec": { type: "string" },
      "agents-url": { type: "string" },
    },
  });
  const sub = required(
    positionals[0],
    "daemon subcommand (install | uninstall | status | run)",
  );
  const intervalSec =
    parseOptionalInt(values["interval-sec"], "--interval-sec") ??
    DEFAULT_AGENT_DAEMON_INTERVAL_SEC;
  const paths = defaultAgentReporterPaths();
  const spec = agentDaemonLaunchAgent(paths, intervalSec);

  switch (sub) {
    case "install": {
      assertDarwin("agent daemon install");
      await installLaunchAgentJob(spec);
      const out = {
        installed: true,
        label: spec.label,
        plistPath: spec.plistPath,
        intervalSec,
      };
      console.log(
        values.json
          ? JSON.stringify(out)
          : `Installed ${spec.label} LaunchAgent at ${spec.plistPath} (interval ${String(intervalSec)}s)`,
      );
      return;
    }
    case "uninstall": {
      assertDarwin("agent daemon uninstall");
      await uninstallLaunchAgentJob(spec);
      const out = {
        uninstalled: true,
        label: spec.label,
        plistPath: spec.plistPath,
      };
      console.log(
        values.json
          ? JSON.stringify(out)
          : `Removed ${spec.label} LaunchAgent (${spec.plistPath})`,
      );
      return;
    }
    case "status": {
      const status = await launchAgentJobStatus(spec);
      const out = {
        label: spec.label,
        plistPath: spec.plistPath,
        logsDir: spec.logsDir,
        ...status,
      };
      console.log(
        values.json
          ? JSON.stringify(out)
          : `${spec.label}: ${status.installed ? "installed" : "not installed"} (${status.loaded ? "loaded" : "not loaded"})`,
      );
      return;
    }
    case "run":
      await runDaemonAction({
        agentsUrl: values["agents-url"],
        once: values.once,
        json: values.json,
        intervalSec,
        paths,
      });
      return;
    default:
      throw new Error(`Unknown agent daemon subcommand: ${sub}`);
  }
}

export async function handleIdentityHookSubcommand(
  args: string[],
): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      event: { type: "string", default: "start" },
      "agents-url": { type: "string" },
      "local-only": { type: "boolean", default: false },
    },
  });
  const harness = required(
    positionals[0],
    "Harness (claude-code|cursor|codex)",
  );
  const eventRaw = values.event;
  if (eventRaw !== "start" && eventRaw !== "end") {
    throw new Error(`--event must be "start" or "end" (got "${eventRaw}")`);
  }
  const event: IdentityHookEvent = eventRaw;
  const rawStdin = await Bun.stdin.text();
  const stdinText = rawStdin.trim();
  const payload: unknown = stdinText.length === 0 ? {} : JSON.parse(stdinText);
  if (values["local-only"]) {
    const { runLocalUsageHook } =
      await import("#lib/agent/usage-identity-hook.ts");
    await runLocalUsageHook(harness, payload, Bun.env, { event });
    console.log("{}");
    return;
  }
  const client = await createAgentsClient({
    baseUrl: values["agents-url"],
    timeoutMs: 2000,
  }).catch(() => null);
  const output = await runIdentityHook(harness, payload, Bun.env, {
    event,
    client,
  });
  console.log(JSON.stringify(output));
}

export async function handleBackfillSubcommand(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      json: { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      limit: { type: "string" },
      "agents-url": { type: "string" },
      url: { type: "string" },
    },
  });
  const report = await runLiveBackfill({
    dryRun: values["dry-run"],
    limit: parseOptionalInt(values.limit, "--limit"),
    agentsUrl: values["agents-url"],
    trackerUrl: values.url,
  });
  console.log(
    values.json ? JSON.stringify(report) : formatBackfillReport(report),
  );
}
