import { parseArgs } from "node:util";
import { prClaimCommand, prUnclaimCommand } from "./claim.ts";
import { prHandoffCommand } from "./handoff.ts";
import { prOrphansCommand } from "./orphans.ts";

function helpRequested(args: readonly string[]): boolean {
  return args.includes("--help") || args.includes("-h");
}

function parseStaleHours(raw: string | undefined): number | undefined {
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new Error("--stale-hours must be a positive number");
  }
  return parsed;
}

export async function handlePrOrphans(args: string[]): Promise<void> {
  if (helpRequested(args)) {
    console.log(`Usage: toolkit pr orphans [OPTIONS]

Classify all open pull requests by live Herdr ownership state (orphan,
queue_autopilot, owner_blocked, active, exempt) and suggest live non-blocked
Herdr candidate agents for unowned PRs.

Options:
  --all-repos         Include open PRs across all shepherdjerred repositories
  --include-exempt    Include exempt PRs (e.g. release-please, unowned-ok)
  --fail-on-orphan    Exit 1 if any orphan or urgent queue_autopilot PR exists
  --stale-hours <N>   Hours before an idle owner on a failing PR is flagged (default: 6)
  --agents-url <URL>  Override packages/agents URL
  --hub-url <URL>     Override Hub Merge URL
  --json              Output structured JSON`);
    return;
  }
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      "all-repos": { type: "boolean", default: false },
      "include-exempt": { type: "boolean", default: false },
      "fail-on-orphan": { type: "boolean", default: false },
      "stale-hours": { type: "string" },
      "agents-url": { type: "string" },
      "hub-url": { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  if (positionals.length > 0) {
    throw new Error("toolkit pr orphans does not accept positional arguments");
  }
  await prOrphansCommand({
    allRepos: values["all-repos"],
    includeExempt: values["include-exempt"],
    failOnOrphan: values["fail-on-orphan"],
    staleHours: parseStaleHours(values["stale-hours"]),
    agentsUrl: values["agents-url"],
    hubUrl: values["hub-url"],
    json: values.json,
  });
}

export async function handlePrClaim(args: string[]): Promise<void> {
  if (helpRequested(args)) {
    console.log(`Usage: toolkit pr claim <PR...> [OPTIONS]

Record explicit PR ownership (role=owner, status=claimed) for the current agent.

Options:
  --note <text>       Optional ownership note stored in link metadata
  --repo <owner/repo> Default repository for bare PR numbers (default: shepherdjerred/monorepo)
  --agents-url <URL>  Override packages/agents URL
  --json              Output structured JSON`);
    return;
  }
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      note: { type: "string" },
      repo: { type: "string" },
      "agents-url": { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  await prClaimCommand(positionals, {
    note: values.note,
    repo: values.repo,
    agentsUrl: values["agents-url"],
    json: values.json,
  });
}

export async function handlePrUnclaim(args: string[]): Promise<void> {
  if (helpRequested(args)) {
    console.log(`Usage: toolkit pr unclaim <PR...> [OPTIONS]

Release PR ownership (role=owner, status=released) for the current agent.

Options:
  --repo <owner/repo> Default repository for bare PR numbers (default: shepherdjerred/monorepo)
  --agents-url <URL>  Override packages/agents URL
  --json              Output structured JSON`);
    return;
  }
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      repo: { type: "string" },
      "agents-url": { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  await prUnclaimCommand(positionals, {
    repo: values.repo,
    agentsUrl: values["agents-url"],
    json: values.json,
  });
}

export async function handlePrHandoff(args: string[]): Promise<void> {
  if (helpRequested(args)) {
    console.log(`Usage: toolkit pr handoff <PR...> --to <hc-addr|agent-key> [OPTIONS]

Transfer PR ownership to a live, non-blocked Herdr agent and deliver a
structured [PR OWNERSHIP HANDOFF] message via hc send (never --force).

Options:
  --to <target>       Target Herdr address (e.g. t17v, karpathy/t5d) or agent key (required)
  --message <text>    Optional handoff context message
  --repo <owner/repo> Default repository for bare PR numbers (default: shepherdjerred/monorepo)
  --dry-run           Resolve and validate target without mutating registry or sending
  --agents-url <URL>  Override packages/agents URL
  --json              Output structured JSON`);
    return;
  }
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      to: { type: "string" },
      message: { type: "string" },
      repo: { type: "string" },
      "dry-run": { type: "boolean", default: false },
      "agents-url": { type: "string" },
      json: { type: "boolean", default: false },
    },
  });
  if (values.to === undefined || values.to.trim().length === 0) {
    throw new Error("--to <hc-addr|agent-key> is required");
  }
  await prHandoffCommand(positionals, {
    to: values.to,
    message: values.message,
    repo: values.repo,
    dryRun: values["dry-run"],
    agentsUrl: values["agents-url"],
    json: values.json,
  });
}
