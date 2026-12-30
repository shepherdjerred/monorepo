import type {
  ApprovalDecision,
  ApprovalRisk,
  BrokerRequest,
  BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";
import type { ApprovalDescriptor } from "#src/node/broker-actions.ts";
import type { HostCliExecutor } from "#src/node/broker-executors.ts";
import {
  extractCliPositionals,
  extractFlagValue,
  runGatedHostCli,
  type CliGateOutcome,
} from "#src/node/gates/gate-helpers.ts";

const BLOCKED_SANDBOX_FLAGS = new Set(["--bridge-token", "--rcon-password"]);

const READ_ONLY_SUBCOMMANDS = new Set([
  "info",
  "worlds",
  "players",
  "blocks",
  "entities",
  "logs",
  "events",
  "watch",
  "status",
  "help",
]);

const READ_ONLY_BUILD_ACTIONS = new Set([
  "lint",
  "render",
  "capture",
  "preview",
  "status",
]);

const READ_ONLY_SANDBOX_ACTIONS = new Set(["ls", "list", "status"]);
const READ_ONLY_SNAPSHOT_ACTIONS = new Set(["ls", "list"]);
const READ_ONLY_LIVE_ACTIONS = new Set(["status", "journal"]);

const CONSOLE_SUBCOMMANDS = new Set(["cmd", "console", "rcon"]);

const HIGH_RISK_SUBCOMMANDS = new Set([
  "we",
  "we-undo",
  "restore",
  "build",
  "paste",
]);

const HIGH_RISK_CONSOLE_HEADS = new Set([
  "stop",
  "restart",
  "op",
  "deop",
  "ban",
  "pardon",
  "whitelist",
  "kill",
  "clear",
  "setblock",
  "fill",
  "summon",
  "tp",
  "gamemode",
  "difficulty",
  "gamerule",
  "lp",
  "luckperms",
]);

const FLAGS_WITH_VALUE = new Set([
  "--target",
  "-t",
  "--reason",
  "--session",
  "--world",
  "--pos1",
  "--pos2",
  "--at",
  "--affects",
  "--record",
  "--file",
  "--rotate",
  "--steps",
  "--label",
  "--out",
  "--since",
  "--limit",
  "-n",
  "--ttl",
  "--profile",
  "--artifact-file",
  "--map-directory",
  "--world-dir",
  "--map-spawn",
  "--rollout-url",
  "--rollout-deployment",
  "--capture-feature",
  "--provider",
  "--confirm",
  "--actor",
  "--timeout",
  "--dir",
]);

function hasFlag(args: readonly string[], names: ReadonlySet<string>): boolean {
  for (const token of args) {
    const lower = token.toLowerCase();
    const eqIdx = lower.indexOf("=");
    const flagName = eqIdx === -1 ? lower : lower.slice(0, eqIdx);
    if (names.has(flagName)) return true;
  }
  return false;
}

function hasLiveTargetFlag(args: readonly string[]): boolean {
  for (let i = 0; i < args.length; i += 1) {
    const lower = (args[i] ?? "").toLowerCase();
    if (lower === "--target=live" || lower === "-t=live") return true;
    if (
      (lower === "--target" || lower === "-t") &&
      (args[i + 1] ?? "").toLowerCase() === "live"
    ) {
      return true;
    }
  }
  return false;
}

function isReadOnlyCommand(subcommand: string, action: string): boolean {
  if (subcommand === "" || READ_ONLY_SUBCOMMANDS.has(subcommand)) return true;
  if (subcommand === "daemon") return action === "status";
  if (subcommand === "sandbox") return READ_ONLY_SANDBOX_ACTIONS.has(action);
  if (subcommand === "snapshot") return READ_ONLY_SNAPSHOT_ACTIONS.has(action);
  if (subcommand === "build") return READ_ONLY_BUILD_ACTIONS.has(action);
  if (subcommand === "region") return action === "read";
  if (subcommand === "live") return READ_ONLY_LIVE_ACTIONS.has(action);
  return false;
}

function extractConsoleCommandHead(commandText: string): string {
  const firstToken = commandText.trim().split(/\s+/u)[0] ?? "";
  return firstToken
    .replace(/^\/+/u, "")
    .replace(/^[\w.-]+:/u, "")
    .toLowerCase();
}

function classifyMcRisk(
  subcommand: string,
  action: string,
  commandText: string,
  args: readonly string[],
): ApprovalRisk {
  if (subcommand === "live" || HIGH_RISK_SUBCOMMANDS.has(subcommand)) {
    return "high";
  }
  if (subcommand === "snapshot" && action === "restore") return "high";
  if (args.includes("--confirm-dangerous")) return "high";
  if (CONSOLE_SUBCOMMANDS.has(subcommand)) {
    const head = extractConsoleCommandHead(commandText);
    if (HIGH_RISK_CONSOLE_HEADS.has(head)) return "high";
  }
  return "medium";
}

function buildCommandSummaryAndText(
  subcommand: string,
  positionals: readonly string[],
  args: readonly string[],
): { readonly commandText: string; readonly summary: string } {
  const rest = positionals.slice(1).join(" ").trim();
  if (CONSOLE_SUBCOMMANDS.has(subcommand)) {
    const commandText = rest || args.join(" ");
    return {
      commandText,
      summary: `Run live TSMC command: ${(rest || "(unspecified)").slice(0, 120)}`,
    };
  }
  if (subcommand === "we") {
    const commandText = rest || args.join(" ");
    return {
      commandText,
      summary: `Run live TSMC we: ${commandText.slice(0, 120)}`,
    };
  }
  const commandText = rest === "" ? subcommand : `${subcommand} ${rest}`;
  const summary =
    rest === ""
      ? `Run live TSMC ${subcommand}`
      : `Run live TSMC ${subcommand}: ${rest.slice(0, 120)}`;
  return { commandText, summary };
}

export function classifyMcCliArgs(args: readonly string[]): CliGateOutcome {
  if (hasFlag(args, BLOCKED_SANDBOX_FLAGS)) {
    return {
      decision: "deny",
      reason:
        "Blocked: --bridge-token and --rcon-password overrides are not permitted from sandboxed Iris (Minecraft credentials are managed by the host broker).",
    };
  }
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    return { decision: "allow" };
  }

  const positionals = extractCliPositionals(args, FLAGS_WITH_VALUE, {
    allowNegativeNumbers: true,
  });
  const subcommand = (positionals[0] ?? "").toLowerCase();
  const action = (positionals[1] ?? "").toLowerCase();
  const isLive = hasLiveTargetFlag(args) || subcommand === "live";

  if (!isLive || isReadOnlyCommand(subcommand, action)) {
    return { decision: "allow" };
  }

  const { commandText, summary } = buildCommandSummaryAndText(
    subcommand,
    positionals,
    args,
  );
  const risk = classifyMcRisk(subcommand, action, commandText, args);
  const reason = extractFlagValue(args, "--reason");

  return {
    decision: "require_approval",
    descriptor: {
      kind: "mc_command",
      scopeKey: "mc:live",
      risk,
      summary,
      details: {
        target: "live",
        subcommand,
        commandText,
        ...(reason === undefined ? {} : { reason }),
        args: [...args],
        risk,
        preferredGrant: "approve_chat",
        allowTimedGrant: true,
      },
    },
  };
}

export function runGatedMcHostCli(options: {
  readonly req: Extract<BrokerRequest, { action: "host_cli" }>;
  readonly isAutonomous: boolean;
  readonly requestApproval: (
    approvalId: string,
    descriptor: ApprovalDescriptor,
  ) => Promise<ApprovalDecision>;
  readonly execute: HostCliExecutor;
}): Promise<BrokerResponse> {
  return runGatedHostCli({
    ...options,
    classify: classifyMcCliArgs,
    autonomousError:
      "Denied: autonomous heartbeat runs cannot execute live TSMC mutations. Ask Jerred in an interactive chat.",
    rejectionLabel: "Live TSMC command",
  });
}
