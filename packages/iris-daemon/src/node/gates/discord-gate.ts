import type {
  ApprovalDecision,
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

const MESSAGE_PREVIEW_LIMIT = 1500;

const READ_ONLY_SUBCOMMANDS = new Set([
  "whoami",
  "guilds",
  "channels",
  "read",
  "wait",
  "help",
]);

const FLAGS_WITH_VALUE = new Set([
  "--as",
  "--ttl",
  "-n",
  "--from",
  "--contains",
  "--timeout",
]);

function hasFlagName(args: readonly string[], targetName: string): boolean {
  for (const token of args) {
    const lower = token.toLowerCase();
    if (lower === targetName || lower.startsWith(`${targetName}=`)) {
      return true;
    }
  }
  return false;
}

function classifySendCommand(
  positionals: readonly string[],
  args: readonly string[],
): CliGateOutcome {
  const channelId = positionals[1] ?? "(unspecified)";
  const msg = positionals.slice(2).join(" ");
  const asFlag = extractFlagValue(args, "--as");
  return {
    decision: "require_approval",
    descriptor: {
      kind: "discord_write",
      scopeKey: `discord:send:${channelId}`,
      risk: "high",
      summary: `Send Discord message to channel ${channelId}`,
      details: {
        action: "send",
        channelId,
        identity: asFlag ?? "default",
        messagePreview: msg.slice(0, MESSAGE_PREVIEW_LIMIT),
        truncated: msg.length > MESSAGE_PREVIEW_LIMIT,
        allowTimedGrant: false,
        risk: "high",
        args: [...args],
      },
    },
  };
}

function classifySlashCommand(
  positionals: readonly string[],
  args: readonly string[],
): CliGateOutcome {
  const channelId = positionals[1] ?? "(unspecified)";
  const botId = positionals[2] ?? "(unspecified)";
  const command = positionals[3] ?? "(unspecified)";
  const commandArgs = positionals.slice(4);
  return {
    decision: "require_approval",
    descriptor: {
      kind: "discord_write",
      scopeKey: `discord:slash:${channelId}:${command}`,
      risk: "high",
      summary: `Run Discord slash command /${command} in channel ${channelId}`,
      details: {
        action: "slash",
        channelId,
        botId,
        command,
        commandArgs,
        allowTimedGrant: false,
        risk: "high",
        args: [...args],
      },
    },
  };
}

function classifyVoiceCommand(
  positionals: readonly string[],
  args: readonly string[],
): CliGateOutcome {
  const action = (positionals[1] ?? "").toLowerCase();
  if (action === "states") return { decision: "allow" };
  if (action === "join") {
    const channelId = positionals[2] ?? "(unspecified)";
    return {
      decision: "require_approval",
      descriptor: {
        kind: "discord_write",
        scopeKey: "discord:voice",
        risk: "medium",
        summary: `Join Discord voice channel ${channelId}`,
        details: {
          action: "voice_join",
          channelId,
          allowTimedGrant: false,
          risk: "medium",
          args: [...args],
        },
      },
    };
  }
  if (action === "leave") {
    return {
      decision: "require_approval",
      descriptor: {
        kind: "discord_write",
        scopeKey: "discord:voice",
        risk: "medium",
        summary: "Leave Discord voice channel",
        details: {
          action: "voice_leave",
          allowTimedGrant: false,
          risk: "medium",
          args: [...args],
        },
      },
    };
  }
  return {
    decision: "require_approval",
    descriptor: {
      kind: "discord_write",
      scopeKey: "discord:voice",
      risk: "high",
      summary: `Run Discord voice command: ${args.join(" ").slice(0, 120)}`,
      details: {
        action: `voice_${action || "unknown"}`,
        allowTimedGrant: false,
        risk: "high",
        args: [...args],
      },
    },
  };
}

function classifyDaemonCommand(
  positionals: readonly string[],
  args: readonly string[],
): CliGateOutcome {
  const action = (positionals[1] ?? "").toLowerCase();
  if (action === "status" || action === "start") {
    return { decision: "allow" };
  }
  const isStop = action === "stop";
  return {
    decision: "require_approval",
    descriptor: {
      kind: "discord_write",
      scopeKey: isStop
        ? "discord:daemon:stop"
        : `discord:daemon:${action || "unknown"}`,
      risk: "high",
      summary: isStop
        ? "Stop Discord session daemon"
        : `Run Discord daemon command: ${args.join(" ").slice(0, 120)}`,
      details: {
        action: isStop ? "daemon_stop" : `daemon_${action || "unknown"}`,
        allowTimedGrant: false,
        risk: "high",
        args: [...args],
      },
    },
  };
}

export function classifyDiscordCliArgs(
  args: readonly string[],
): CliGateOutcome {
  if (hasFlagName(args, "--password-login")) {
    return {
      decision: "deny",
      reason:
        "Blocked: --password-login is not permitted from sandboxed Iris (Discord credentials are managed by the host broker).",
    };
  }
  const positionals = extractCliPositionals(args, FLAGS_WITH_VALUE);
  const subcommand = (positionals[0] ?? "").toLowerCase();
  if (subcommand === "serve") {
    return {
      decision: "deny",
      reason:
        "Blocked: the hidden 'serve' subcommand is not permitted from sandboxed Iris.",
    };
  }
  if (args.length === 0 || args.includes("--help") || args.includes("-h")) {
    return { decision: "allow" };
  }
  if (subcommand === "" || READ_ONLY_SUBCOMMANDS.has(subcommand)) {
    return { decision: "allow" };
  }
  if (subcommand === "daemon") {
    return classifyDaemonCommand(positionals, args);
  }
  if (subcommand === "voice") {
    return classifyVoiceCommand(positionals, args);
  }
  if (subcommand === "send") {
    return classifySendCommand(positionals, args);
  }
  if (subcommand === "slash") {
    return classifySlashCommand(positionals, args);
  }
  return {
    decision: "require_approval",
    descriptor: {
      kind: "discord_write",
      scopeKey: `discord:${subcommand}`,
      risk: "high",
      summary: `Run Discord command: ${args.join(" ").slice(0, 120)}`,
      details: {
        action: subcommand,
        allowTimedGrant: false,
        risk: "high",
        args: [...args],
      },
    },
  };
}

export function runGatedDiscordHostCli(options: {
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
    classify: classifyDiscordCliArgs,
    autonomousError:
      "Denied: autonomous heartbeat runs cannot perform Discord write actions. Ask Jerred in an interactive chat.",
    rejectionLabel: "Discord action",
  });
}
