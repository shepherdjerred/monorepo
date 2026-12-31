import { DiscordLoginError } from "#lib/discord/login-failure.ts";
import { parseArgs } from "node:util";
import {
  daemonStartCommand,
  daemonStatusCommand,
  daemonStopCommand,
} from "#commands/discord/daemon.ts";
import { channelsCommand, guildsCommand } from "#commands/discord/info.ts";
import {
  readCommand,
  sendCommand,
  waitCommand,
} from "#commands/discord/messages.ts";
import { slashCommand } from "#commands/discord/slash.ts";
import {
  handleDmsArgs,
  handleSavedArgs,
  handleSearchArgs,
} from "#commands/discord/lookup.ts";
import { handleMintTokens } from "#commands/discord/mint-tokens.ts";
import {
  voiceJoinCommand,
  voiceLeaveCommand,
  voiceStatesCommand,
} from "#commands/discord/voice.ts";
import {
  namedIdentityFromArgs,
  parseIdentityTarget,
} from "#lib/discord/identity.ts";
import { DEFAULT_TTL_SECONDS } from "#lib/discord/ipc.ts";
import { parseTtl } from "@shepherdjerred/unix-socket-daemon";

const USAGE = `
toolkit discord — act on Discord through a session daemon

Identities:
  --as storm      The Storm's bot            (own daemon and token)
  --as me         Jerred's own user account  (own daemon and token; light use only)
  --as bot|user   Pick within the default daemon, which is also used without --as

Daemon (starts on first use; tokens resolved by toolkit):
  toolkit discord daemon start [--ttl 4h] [--as storm|me | --user-only | --password-login]
  toolkit discord daemon status [--as storm|me] [--json]
  toolkit discord daemon stop [--as storm|me]

Read:
  toolkit discord whoami [--as storm|me] [--json]        Identities, uptime, voice presence
  toolkit discord guilds [--as …] [--json]               List guilds per identity
  toolkit discord channels <guildId> [--as …] [--json]   List channels
  toolkit discord read <channelId> [-n 20] [--as …] [--json]   Recent messages (incl. embeds)
  toolkit discord wait <channelId> [--from <userId>] [--contains <str>] [--timeout 30] [--as …]
  toolkit discord search <text…> (--guild <id> [--channel <id>] | --dm <channelId>) [--author <id>] [-n 10] [--as …] [--json]
  toolkit discord dms [-n 50] --as me [--json]           List DMs; open one with read <channelId> --as me
  toolkit discord saved [-n 20] --as me [--json]         Bookmarks and reminders

Act:
  toolkit discord send <channelId> <message…> [--as …]
  toolkit discord slash <channelId> <botId> <command> [args…] [--as me]   Invoke another bot's slash command (user account)
    --direct [--wait-public] [--contains <str>] [--timeout 30]   Use an isolated one-shot user gateway
  toolkit discord voice join <channelId>                 Userbot joins VC; presence persists
  toolkit discord voice leave
  toolkit discord voice states <guildId> [--json]        Who's in VC, streaming flags
  toolkit discord mint-tokens [--streambot 2] [--arcade 1] [--probe-only] [--profile chrome] [--token-file <path>] [--dry-run] [--json]
`;

function parseJsonFlag(args: string[]) {
  return parseArgs({
    args,
    options: { json: { type: "boolean", default: false } },
    allowPositionals: true,
  });
}

function parseTargetedFlags(args: string[]) {
  const parsed = parseArgs({
    args,
    options: {
      json: { type: "boolean", default: false },
      as: { type: "string" },
    },
    allowPositionals: true,
  });
  return { ...parsed, target: parseIdentityTarget(parsed.values.as) };
}

function requirePositional(
  positionals: string[],
  index: number,
  name: string,
  usage: string,
): string {
  const value = positionals[index];
  if (value == null || value.length === 0) {
    console.error(`Error: ${name} is required`);
    console.error(`Usage: ${usage}`);
    process.exit(1);
  }
  return value;
}

/** Daemon commands address a whole daemon, so `--as bot|user` means nothing. */
function requireNamedIdentity(raw: string | undefined) {
  if (raw === undefined) return;
  const { identity } = parseIdentityTarget(raw);
  if (identity === undefined) {
    throw new Error("Daemon commands take --as storm or --as me");
  }
  return identity;
}

async function handleDaemon(args: string[]): Promise<void> {
  const action = args[0] ?? "";
  const rest = args.slice(1);
  switch (action) {
    case "start": {
      const { values } = parseArgs({
        args: rest,
        options: {
          ttl: { type: "string" },
          "password-login": { type: "boolean", default: false },
          "user-only": { type: "boolean", default: false },
          as: { type: "string" },
        },
        allowPositionals: false,
      });
      const ttlSeconds =
        values.ttl == null ? DEFAULT_TTL_SECONDS : parseTtl(values.ttl);
      await daemonStartCommand({
        ttlSeconds,
        passwordLogin: values["password-login"],
        userOnly: values["user-only"],
        identity: requireNamedIdentity(values.as),
      });
      break;
    }
    case "stop": {
      const { values } = parseTargetedFlags(rest);
      await daemonStopCommand(requireNamedIdentity(values.as));
      break;
    }
    case "status": {
      const { values } = parseTargetedFlags(rest);
      await daemonStatusCommand({
        json: values.json,
        identity: requireNamedIdentity(values.as),
      });
      break;
    }
    default:
      console.error("Usage: toolkit discord daemon start|stop|status");
      process.exit(1);
  }
}

async function handleSend(args: string[]): Promise<void> {
  const { values, positionals, target } = parseTargetedFlags(args);
  const channelId = requirePositional(
    positionals,
    0,
    "channel id",
    "toolkit discord send <channelId> <message…> [--as storm|me|bot|user]",
  );
  const content = positionals.slice(1).join(" ");
  if (content.length === 0) {
    console.error("Error: message content is required");
    process.exit(1);
  }
  await sendCommand(channelId, content, { ...target, json: values.json });
}

async function handleRead(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      json: { type: "boolean", default: false },
      n: { type: "string", short: "n" },
      as: { type: "string" },
    },
    allowPositionals: true,
  });
  const channelId = requirePositional(
    positionals,
    0,
    "channel id",
    "toolkit discord read <channelId> [-n 20] [--as storm|me|bot|user] [--json]",
  );
  const limit = values.n == null ? 20 : Number.parseInt(values.n, 10);
  await readCommand(channelId, {
    limit,
    ...parseIdentityTarget(values.as),
    json: values.json,
  });
}

async function handleWait(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      json: { type: "boolean", default: false },
      from: { type: "string" },
      contains: { type: "string" },
      timeout: { type: "string" },
      as: { type: "string" },
    },
    allowPositionals: true,
  });
  const channelId = requirePositional(
    positionals,
    0,
    "channel id",
    "toolkit discord wait <channelId> [--from <userId>] [--contains <str>] [--timeout 30]",
  );
  const timeoutSeconds =
    values.timeout == null ? 30 : Number.parseInt(values.timeout, 10);
  await waitCommand(channelId, {
    fromUserId: values.from,
    contains: values.contains,
    timeoutSeconds,
    identity: parseIdentityTarget(values.as).identity,
    json: values.json,
  });
}

async function handleSlash(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      json: { type: "boolean", default: false },
      direct: { type: "boolean", default: false },
      "wait-public": { type: "boolean", default: false },
      contains: { type: "string" },
      timeout: { type: "string" },
      as: { type: "string" },
    },
    allowPositionals: true,
  });
  const usage =
    "toolkit discord slash <channelId> <botId> <command> [args…] [--direct --wait-public --contains <str> --timeout 30]";
  const channelId = requirePositional(positionals, 0, "channel id", usage);
  const botId = requirePositional(positionals, 1, "bot id", usage);
  const command = requirePositional(positionals, 2, "command name", usage);
  const timeoutSeconds = Number.parseInt(values.timeout ?? "30", 10);
  if (
    !Number.isInteger(timeoutSeconds) ||
    timeoutSeconds < 1 ||
    timeoutSeconds > 600
  ) {
    throw new Error("--timeout must be a whole number from 1 through 600");
  }
  if (values["wait-public"] && !values.direct) {
    throw new Error("--wait-public requires --direct");
  }
  if (values.contains != null && !values["wait-public"]) {
    throw new Error("--contains requires --wait-public");
  }
  const { identity } = parseIdentityTarget(values.as);
  if (identity !== undefined && values.direct) {
    throw new Error(`--direct cannot be combined with --as ${identity}`);
  }
  await slashCommand({
    identity,
    channelId,
    botId,
    command,
    args: positionals.slice(3),
    json: values.json,
    direct: values.direct,
    waitForPublicResponse: values["wait-public"],
    publicResponseContains: values.contains,
    timeoutSeconds,
  });
}

async function handleVoice(args: string[]): Promise<void> {
  const action = args[0] ?? "";
  const rest = args.slice(1);
  switch (action) {
    case "join": {
      const { values, positionals } = parseJsonFlag(rest);
      const channelId = requirePositional(
        positionals,
        0,
        "voice channel id",
        "toolkit discord voice join <channelId>",
      );
      await voiceJoinCommand(channelId, { json: values.json });
      break;
    }
    case "leave": {
      const { values } = parseJsonFlag(rest);
      await voiceLeaveCommand({ json: values.json });
      break;
    }
    case "states": {
      const { values, positionals } = parseJsonFlag(rest);
      const guildId = requirePositional(
        positionals,
        0,
        "guild id",
        "toolkit discord voice states <guildId> [--json]",
      );
      await voiceStatesCommand(guildId, { json: values.json });
      break;
    }
    default:
      console.error("Usage: toolkit discord voice join|leave|states");
      process.exit(1);
  }
}

function exitWithDiscordError(error: unknown): never {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(error instanceof DiscordLoginError ? error.exitCode : 1);
}

async function handleServe(args: string[]): Promise<void> {
  // hidden: the daemon process itself, spawned by `daemon start`
  const { runDiscordDaemon } = await import("#lib/discord/serve.ts");
  await runDiscordDaemon({
    passwordLogin: args.includes("--password-login"),
    userOnly: args.includes("--user-only"),
    identity: namedIdentityFromArgs(args),
  });
}

async function handleChannels(args: string[]): Promise<void> {
  const { values, positionals, target } = parseTargetedFlags(args);
  const guildId = requirePositional(
    positionals,
    0,
    "guild id",
    "toolkit discord channels <guildId> [--json]",
  );
  await channelsCommand(guildId, {
    json: values.json,
    identity: target.identity,
  });
}

const DISCORD_SUBCOMMANDS: Readonly<
  Record<string, (args: string[]) => Promise<void>>
> = {
  daemon: handleDaemon,
  serve: handleServe,
  whoami: async (args) => {
    const { values } = parseTargetedFlags(args);
    await daemonStatusCommand({
      json: values.json,
      identity: requireNamedIdentity(values.as),
    });
  },
  guilds: async (args) => {
    const { values, target } = parseTargetedFlags(args);
    await guildsCommand({ json: values.json, identity: target.identity });
  },
  channels: handleChannels,
  send: handleSend,
  read: handleRead,
  wait: handleWait,
  search: handleSearchArgs,
  dms: handleDmsArgs,
  saved: handleSavedArgs,
  slash: handleSlash,
  voice: handleVoice,
  "mint-tokens": handleMintTokens,
};

export async function handleDiscordCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  if (
    subcommand === undefined ||
    subcommand === "--help" ||
    subcommand === "help"
  ) {
    console.log(USAGE);
    return;
  }
  const handler = DISCORD_SUBCOMMANDS[subcommand];
  if (handler === undefined) {
    console.error(`Unknown discord subcommand: ${subcommand}`);
    console.log(USAGE);
    process.exit(1);
  }
  try {
    await handler(args);
  } catch (error) {
    exitWithDiscordError(error);
  }
}
