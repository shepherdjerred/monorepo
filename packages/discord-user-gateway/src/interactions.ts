import { z } from "zod";

const SlashCommandOptionSchema = z.object({
  name: z.string(),
  type: z.number().int(),
});

const SlashCommandSchema = z.object({
  id: z.string(),
  application_id: z.string(),
  name: z.string(),
  type: z.number().int().default(1),
  version: z.string().default("1"),
  options: z.array(SlashCommandOptionSchema).optional(),
});

const SlashIndexSchema = z.object({
  application_commands: z.array(SlashCommandSchema).default([]),
});

const DISCORD_EPOCH_MS = 1_420_070_400_000n;
let nonceCounter = 0n;

function generateDiscordSnowflakeNonce(): string {
  const timestamp = BigInt(Date.now()) - DISCORD_EPOCH_MS;
  nonceCounter = (nonceCounter + 1n) & 4095n;
  return String((timestamp << 22n) | nonceCounter);
}

/** The `POST /interactions` body for a slash command listed in a guild's index. */
export function buildSlashInteraction(params: {
  /** Raw `GET /guilds/{id}/application-command-index` response. */
  readonly index: unknown;
  readonly guildId: string;
  readonly channelId: string;
  readonly botId: string;
  readonly command: string;
  readonly args: readonly string[];
  readonly sessionId: string | null;
}) {
  const index = SlashIndexSchema.parse(params.index);
  const cmd = index.application_commands.find(
    (entry) =>
      entry.application_id === params.botId && entry.name === params.command,
  );
  if (cmd === undefined) {
    throw new Error(
      `Slash command /${params.command} for bot ${params.botId} not found in guild ${params.guildId}`,
    );
  }
  const options = (cmd.options ?? [])
    .slice(0, params.args.length)
    .map((option, idx) => ({
      type: option.type,
      name: option.name,
      value: params.args[idx],
    }));
  return {
    type: 2,
    application_id: params.botId,
    guild_id: params.guildId,
    channel_id: params.channelId,
    session_id: params.sessionId ?? "0",
    data: {
      version: cmd.version,
      id: cmd.id,
      name: cmd.name,
      type: cmd.type,
      options,
      application_command: cmd,
      attachments: [],
    },
    nonce: generateDiscordSnowflakeNonce(),
  };
}
