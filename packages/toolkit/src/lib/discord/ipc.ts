import os from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  IdentityKindSchema,
  NamedIdentitySchema,
  type NamedIdentity,
} from "#lib/discord/identity.ts";

// Filesystem layout for the session-scoped daemon. The socket lives in the
// user's home dir with 0600 perms; tokens never touch disk.
export const DISCORD_DIR =
  Bun.env["TOOLKIT_DISCORD_DIR"] ??
  path.join(os.homedir(), ".toolkit", "discord");
export const SOCKET_PATH = path.join(DISCORD_DIR, "daemon.sock");
export const STATE_PATH = path.join(DISCORD_DIR, "state.json");
export const LOGS_DIR = path.join(DISCORD_DIR, "logs");

type DiscordDaemonPaths = {
  readonly socket: string;
  readonly state: string;
  readonly logs: string;
};

export function discordDaemonPaths(
  identity: NamedIdentity | undefined,
): DiscordDaemonPaths {
  if (identity === undefined) {
    return { socket: SOCKET_PATH, state: STATE_PATH, logs: LOGS_DIR };
  }
  const directory = path.join(DISCORD_DIR, "identities", identity);
  return {
    socket: path.join(directory, "daemon.sock"),
    state: path.join(directory, "state.json"),
    logs: path.join(directory, "logs"),
  };
}

export const DEFAULT_TTL_SECONDS = 4 * 60 * 60;

export const IdentitySchema = z.object({
  id: z.string(),
  tag: z.string(),
});

export const DaemonStateSchema = z.object({
  pid: z.number(),
  startedAt: z.string(),
  ttlSeconds: z.number(),
  identity: NamedIdentitySchema.optional(),
  identities: z.object({
    bot: IdentitySchema.optional(),
    user: IdentitySchema.optional(),
  }),
});
export type DaemonState = z.infer<typeof DaemonStateSchema>;

export const EmbedSchema = z.object({
  title: z.string().nullable(),
  description: z.string().nullable(),
  fields: z.array(z.object({ name: z.string(), value: z.string() })),
});

export const MessageSchema = z.object({
  id: z.string(),
  channelId: z.string(),
  authorId: z.string(),
  authorTag: z.string(),
  authorIsBot: z.boolean(),
  content: z.string(),
  createdAt: z.string(),
  embeds: z.array(EmbedSchema),
  attachments: z.array(z.object({ name: z.string(), url: z.string() })),
  // Daemons started before direct slash support omit mention metadata. Defaults
  // keep their read/wait/slash responses usable until their normal TTL restart.
  mentionUserIds: z.array(z.string()).default([]),
  mentionRoleIds: z.array(z.string()).default([]),
  mentionsEveryone: z.boolean().default(false),
});
export type IpcMessage = z.infer<typeof MessageSchema>;

export const StatusResponseSchema = z.object({
  pid: z.number(),
  startedAt: z.string(),
  ttlSeconds: z.number(),
  idleSeconds: z.number(),
  identity: NamedIdentitySchema.optional(),
  identities: z.object({
    bot: IdentitySchema.optional(),
    user: IdentitySchema.optional(),
  }),
  voice: z.object({ guildId: z.string(), channelId: z.string() }).nullable(),
});
export type StatusResponse = z.infer<typeof StatusResponseSchema>;

export const SendRequestSchema = z.object({
  channelId: z.string(),
  content: z.string(),
  as: IdentityKindSchema.optional(),
});
export const SendResponseSchema = z.object({
  messageId: z.string(),
  as: IdentityKindSchema,
});

export const ReadRequestSchema = z.object({
  channelId: z.string(),
  limit: z.number().int().min(1).max(100),
  as: IdentityKindSchema.optional(),
  messageId: z.string().regex(/^\d+$/).optional(),
});
export const ReadResponseSchema = z.object({
  messages: z.array(MessageSchema),
});

const SnowflakeSchema = z.string().regex(/^\d+$/, "must be a numeric ID");

export const SearchRequestSchema = z
  .object({
    content: z.string().min(1).max(1024),
    guildId: SnowflakeSchema.optional(),
    dmChannelId: SnowflakeSchema.optional(),
    channelId: SnowflakeSchema.optional(),
    authorId: SnowflakeSchema.optional(),
    limit: z.number().int().min(1).max(25),
    as: IdentityKindSchema.optional(),
  })
  .refine(
    (request) =>
      (request.guildId === undefined) !== (request.dmChannelId === undefined),
    "Search needs exactly one of a guild or a DM channel",
  )
  .refine(
    (request) =>
      request.channelId === undefined || request.guildId !== undefined,
    "A channel filter only applies to a guild search",
  );
export const SearchResponseSchema = z.object({
  totalResults: z.number(),
  messages: z.array(MessageSchema),
});

export const DmsResponseSchema = z.object({
  dms: z.array(
    z.object({
      id: z.string(),
      type: z.string(),
      name: z.string().nullable(),
      recipients: z.array(z.object({ id: z.string(), tag: z.string() })),
      lastMessageId: z.string().nullable(),
    }),
  ),
});

export const SavedResponseSchema = z.object({
  saved: z.array(
    z.object({
      channelId: z.string(),
      messageId: z.string(),
      guildId: z.string().nullable(),
      savedAt: z.string(),
      dueAt: z.string().nullable(),
      message: MessageSchema.nullable(),
    }),
  ),
});

export const WaitRequestSchema = z.object({
  channelId: z.string(),
  fromUserId: z.string().optional(),
  contains: z.string().optional(),
  timeoutSeconds: z.number().int().min(1).max(600),
});
export const WaitResponseSchema = z.object({
  message: MessageSchema.nullable(),
  timedOut: z.boolean(),
});

export const SlashRequestSchema = z.object({
  channelId: z.string(),
  botId: z.string(),
  command: z.string(),
  args: z.array(z.string()),
  timeoutSeconds: z.number().int().min(1).max(600).default(30),
});
export const SlashResponseSchema = z.object({
  invoked: z.boolean(),
  reply: MessageSchema.nullable(),
});

export const DirectSlashResponseSchema = z.object({
  invoked: z.boolean(),
  invokingUserId: z.string(),
  reply: MessageSchema.nullable(),
  publicResponse: MessageSchema.nullable(),
  publicResponseTimedOut: z.boolean(),
});
export type DirectSlashResponse = z.infer<typeof DirectSlashResponseSchema>;

export const VoiceJoinRequestSchema = z.object({
  channelId: z.string(),
});
export const VoiceJoinResponseSchema = z.object({
  guildId: z.string(),
  channelId: z.string(),
});

export const VoiceLeaveResponseSchema = z.object({
  left: z.boolean(),
});

export const VoiceStateSchema = z.object({
  userId: z.string(),
  userTag: z.string().nullable(),
  channelId: z.string().nullable(),
  streaming: z.boolean(),
  selfVideo: z.boolean(),
  selfMute: z.boolean(),
  selfDeaf: z.boolean(),
});
export const VoiceStatesResponseSchema = z.object({
  states: z.array(VoiceStateSchema),
});

export const GuildInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
});
export const GuildsResponseSchema = z.object({
  bot: z.array(GuildInfoSchema),
  user: z.array(GuildInfoSchema),
});

export const ChannelInfoSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string(),
  parentName: z.string().nullable(),
});
export const ChannelsResponseSchema = z.object({
  channels: z.array(ChannelInfoSchema),
});

export const ErrorResponseSchema = z.object({
  error: z.string(),
});
