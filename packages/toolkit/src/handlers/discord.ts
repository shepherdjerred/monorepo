import { z } from "zod";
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
import { mintTokensCommand } from "#commands/discord/mint-tokens.ts";
import {
  voiceJoinCommand,
  voiceLeaveCommand,
  voiceStatesCommand,
} from "#commands/discord/voice.ts";
import { DEFAULT_TTL_SECONDS, IdentityKindSchema } from "#lib/discord/ipc.ts";
import { parseTtl } from "@shepherdjerred/unix-socket-daemon";
import type { DiscordClientProfileName } from "@shepherdjerred/discord-user-gateway/fingerprint";

const USAGE = `
toolkit discord — act on Discord through a session daemon

Daemon (start once per session; tokens resolved by toolkit from Keychain):
  toolkit discord daemon start [--ttl 4h] [--user-only|--password-login]
  toolkit discord daemon status [--json]
  toolkit discord daemon stop

Commands (talk to the running daemon):
  toolkit discord whoami                                 Identities, uptime, voice presence
  toolkit discord guilds [--json]                        List guilds per identity
  toolkit discord channels <guildId> [--json]            List channels
  toolkit discord send <channelId> <message…> [--as bot|user]
  toolkit discord read <channelId> [-n 20] [--as bot|user] [--json]      Recent messages (incl. embeds)
  toolkit discord wait <channelId> [--from <userId>] [--contains <str>] [--timeout 30]
  toolkit discord slash <channelId> <botId> <command> [args…]   Invoke another bot's slash command (userbot)
    --direct [--wait-public] [--contains <str>] [--timeout 30]   Use an isolated one-shot user gateway
  toolkit discord voice join <channelId>                 Userbot joins VC; presence persists
  toolkit discord voice leave
  toolkit discord voice states <guildId> [--json]        Who's in VC, streaming flags
  toolkit discord mint-tokens [--streambot 2] [--arcade 1] [--probe-only] [--profile chrome] [--soak 15] [--token-file <path>] [--dry-run] [--json]
`;

function parseJsonFlag(args: string[]) {
  return parseArgs({
    args,
    options: { json: { type: "boolean", default: false } },
    allowPositionals: true,
  });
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
        },
        allowPositionals: false,
      });
      const ttlSeconds =
        values.ttl == null ? DEFAULT_TTL_SECONDS : parseTtl(values.ttl);
      await daemonStartCommand({
        ttlSeconds,
        passwordLogin: values["password-login"],
        userOnly: values["user-only"],
      });
      break;
    }
    case "stop": {
      await daemonStopCommand();
      break;
    }
    case "status": {
      const { values } = parseJsonFlag(rest);
      await daemonStatusCommand({ json: values.json });
      break;
    }
    default:
      console.error("Usage: toolkit discord daemon start|stop|status");
      process.exit(1);
  }
}

async function handleSend(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      json: { type: "boolean", default: false },
      as: { type: "string" },
    },
    allowPositionals: true,
  });
  const channelId = requirePositional(
    positionals,
    0,
    "channel id",
    "toolkit discord send <channelId> <message…> [--as bot|user]",
  );
  const content = positionals.slice(1).join(" ");
  if (content.length === 0) {
    console.error("Error: message content is required");
    process.exit(1);
  }
  const as =
    values.as == null ? undefined : IdentityKindSchema.parse(values.as);
  await sendCommand(channelId, content, { as, json: values.json });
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
    "toolkit discord read <channelId> [-n 20] [--as bot|user] [--json]",
  );
  const limit = values.n == null ? 20 : Number.parseInt(values.n, 10);
  const as =
    values.as == null ? undefined : IdentityKindSchema.parse(values.as);
  await readCommand(channelId, { limit, as, json: values.json });
}

async function handleWait(args: string[]): Promise<void> {
  const { values, positionals } = parseArgs({
    args,
    options: {
      json: { type: "boolean", default: false },
      from: { type: "string" },
      contains: { type: "string" },
      timeout: { type: "string" },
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
  await slashCommand({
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

const ProfileNameSchema = z.enum([
  "chrome",
  "safari",
  "firefox",
  "edge",
  "discord_desktop",
]);

function parseProfileName(raw: string | undefined): DiscordClientProfileName {
  const parsed = ProfileNameSchema.safeParse(raw ?? "chrome");
  if (!parsed.success) {
    throw new Error(
      `Unsupported --profile "${String(raw)}". Expected one of: chrome, safari, firefox, edge, discord_desktop`,
    );
  }
  return parsed.data;
}

async function handleMintTokens(args: string[]): Promise<void> {
  const { values } = parseArgs({
    args,
    options: {
      streambot: { type: "string" },
      arcade: { type: "string" },
      profile: { type: "string" },
      soak: { type: "string" },
      "token-file": { type: "string" },
      "probe-only": { type: "boolean", default: false },
      "dry-run": { type: "boolean", default: false },
      json: { type: "boolean", default: false },
    },
    allowPositionals: false,
  });
  const probeOnly = values["probe-only"];
  const streambotCount = Number.parseInt(values.streambot ?? "2", 10);
  const arcadeCount = Number.parseInt(values.arcade ?? "1", 10);
  const soakSeconds = Number.parseInt(
    values.soak ?? (probeOnly ? "65" : "15"),
    10,
  );
  if (!Number.isInteger(streambotCount) || streambotCount < 0) {
    throw new Error("--streambot must be a non-negative integer");
  }
  if (!Number.isInteger(arcadeCount) || arcadeCount < 0) {
    throw new Error("--arcade must be a non-negative integer");
  }
  if (!Number.isInteger(soakSeconds) || soakSeconds < 0 || soakSeconds > 600) {
    throw new Error("--soak must be a whole number from 0 through 600");
  }
  await mintTokensCommand({
    streambotCount,
    arcadeCount,
    profile: parseProfileName(values.profile),
    soakSeconds,
    tokenFile: values["token-file"],
    probeOnly,
    dryRun: values["dry-run"],
    json: values.json,
  });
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
  });
}

async function handleChannels(args: string[]): Promise<void> {
  const { values, positionals } = parseJsonFlag(args);
  const guildId = requirePositional(
    positionals,
    0,
    "guild id",
    "toolkit discord channels <guildId> [--json]",
  );
  await channelsCommand(guildId, { json: values.json });
}

const DISCORD_SUBCOMMANDS: Readonly<
  Record<string, (args: string[]) => Promise<void>>
> = {
  daemon: handleDaemon,
  serve: handleServe,
  whoami: async (args) => {
    await daemonStatusCommand({ json: parseJsonFlag(args).values.json });
  },
  guilds: async (args) => {
    await guildsCommand({ json: parseJsonFlag(args).values.json });
  },
  channels: handleChannels,
  send: handleSend,
  read: handleRead,
  wait: handleWait,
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
