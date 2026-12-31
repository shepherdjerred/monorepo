import { parseArgs } from "node:util";
import type {
  ApprovalDecision,
  BrokerRequest,
  BrokerResponse,
} from "@shepherdjerred/iris-protocol/approvals";
import type { ApprovalDescriptor } from "#src/node/broker-actions.ts";
import type { HostCliExecutor } from "#src/node/broker-executors.ts";
import {
  extractCliPositionals,
  runGatedHostCli,
  type CliGateOutcome,
} from "#src/node/gates/gate-helpers.ts";

const MESSAGE_PREVIEW_LIMIT = 1500;
const SUMMARY_MESSAGE_LIMIT = 120;

const SEND_IDENTITIES = new Set(["storm", "me", "bot", "user"]);

const READ_ONLY_SUBCOMMANDS = new Set([
  "whoami",
  "guilds",
  "channels",
  "read",
  "wait",
  "search",
  "dms",
  "saved",
  "help",
]);

const FLAGS_WITH_VALUE = new Set([
  "--as",
  "--ttl",
  "-n",
  "--from",
  "--contains",
  "--timeout",
  "--guild",
  "--channel",
  "--dm",
  "--author",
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

const NAMED_IDENTITIES: Readonly<Record<string, string>> = {
  storm: "The Storm's bot",
  me: "Jerred's own account",
};

/** Text other bots read as a command, which can kick, ban or delete. */
const BOT_COMMAND_TEXT = /^\s*[!?.$%^&;+\-/~=]{1,2}[a-z]/iu;

function identityLabel(as: string | undefined): string {
  if (as === undefined) return "toolkit's default Discord identity";
  const named = NAMED_IDENTITIES[as];
  return named === undefined
    ? `toolkit's default ${as} identity`
    : `${named} (${as})`;
}

/**
 * Parses `send` exactly as toolkit does, so the identity, channel and message
 * shown and granted are the ones toolkit acts on.
 */
function parseSendArgs(args: readonly string[]) {
  try {
    const { values, positionals } = parseArgs({
      args: args.slice(1),
      options: { json: { type: "boolean" }, as: { type: "string" } },
      allowPositionals: true,
    });
    return { as: values.as, positionals };
  } catch {
    return null;
  }
}

function classifySendCommand(args: readonly string[]): CliGateOutcome {
  const parsed = parseSendArgs(args);
  const channelId = parsed?.positionals[0] ?? "";
  if (parsed === null || !/^\d+$/u.test(channelId)) {
    return {
      decision: "deny",
      reason:
        "Blocked: use `discord send <numeric channelId> <message> --as storm|me`; put -- before a message that starts with a dash.",
    };
  }
  const { as } = parsed;
  if (as !== undefined && !SEND_IDENTITIES.has(as)) {
    return {
      decision: "deny",
      reason: "Blocked: --as must be storm, me, bot or user.",
    };
  }
  const message = parsed.positionals.slice(1).join(" ");
  const grantable =
    as !== undefined &&
    Object.hasOwn(NAMED_IDENTITIES, as) &&
    !BOT_COMMAND_TEXT.test(message);
  return {
    decision: "require_approval",
    descriptor: {
      kind: "discord_write",
      // A chat grant covers this scope: one identity, any destination.
      scopeKey: grantable ? `discord:write:${as}` : `discord:send:${channelId}`,
      risk: "high",
      summary: `Send Discord message as ${identityLabel(as)} to channel ${channelId}: ${message.slice(0, SUMMARY_MESSAGE_LIMIT)}`,
      details: {
        action: "send",
        channelId,
        identity: as ?? "default",
        messagePreview: message.slice(0, MESSAGE_PREVIEW_LIMIT),
        truncated: message.length > MESSAGE_PREVIEW_LIMIT,
        ...(grantable ? { preferredGrant: "approve_chat" } : {}),
        allowTimedGrant: grantable,
        risk: "high",
        args: [...args],
      },
    },
  };
}

function readAsFlag(args: readonly string[]): string | undefined {
  const { values } = parseArgs({
    args: [...args],
    options: { as: { type: "string" } },
    allowPositionals: true,
    strict: false,
  });
  return typeof values.as === "string" ? values.as : undefined;
}

/** Another bot's slash command can moderate, so it is never grantable. */
function classifySlashCommand(
  positionals: readonly string[],
  args: readonly string[],
): CliGateOutcome {
  const channelId = positionals[1] ?? "(unspecified)";
  const botId = positionals[2] ?? "(unspecified)";
  const command = positionals[3] ?? "(unspecified)";
  const commandArgs = positionals.slice(4);
  const as = readAsFlag(args);
  return {
    decision: "require_approval",
    descriptor: {
      kind: "discord_write",
      scopeKey: `discord:slash:${channelId}:${command}`,
      risk: "high",
      summary: `Run Discord slash command /${command} as ${identityLabel(as)} in channel ${channelId}`,
      details: {
        action: "slash",
        channelId,
        botId,
        command,
        commandArgs,
        identity: as ?? "default",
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
  // Toolkit dispatches on the first token, whatever flags follow.
  const subcommand = (args[0] ?? "").toLowerCase();
  if (subcommand === "serve") {
    return {
      decision: "deny",
      reason:
        "Blocked: the hidden 'serve' subcommand is not permitted from sandboxed Iris.",
    };
  }
  // After `--` these are message text, not a request for help.
  const boundary = args.indexOf("--");
  const flags = boundary === -1 ? args : args.slice(0, boundary);
  if (args.length === 0 || flags.includes("--help") || flags.includes("-h")) {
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
    return classifySendCommand(args);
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
