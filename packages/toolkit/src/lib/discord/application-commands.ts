import { z } from "zod/v4";
import { userChannelInfo } from "#lib/discord/channel.ts";
import { DaemonError } from "#lib/discord/error.ts";
import type { ToolkitDiscordUserClient } from "#lib/discord/user-client.ts";

const IndexPermissions = z.object({
  user: z.boolean().optional(),
  roles: z.record(z.string(), z.boolean()).optional(),
  channels: z.record(z.string(), z.boolean()).optional(),
});

export const ApplicationCommandIndex = z.object({
  applications: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      permissions: IndexPermissions.optional(),
    }),
  ),
  application_commands: z.array(
    z.object({
      id: z.string(),
      application_id: z.string(),
      name: z.string(),
      description: z.string(),
      type: z.number().int(),
      options: z.array(z.unknown()).optional(),
      default_member_permissions: z.string().nullable().optional(),
      permissions: IndexPermissions.optional(),
    }),
  ),
});

/** Read metadata only; never invoke an interaction or hide a failed lookup. */
export async function userApplicationCommands(
  client: ToolkitDiscordUserClient | null,
  channelId: string,
) {
  const channel = await userChannelInfo(client, channelId);
  if (client === null || !channel.canView)
    throw new DaemonError("Assigned channel is not visible");
  const result = ApplicationCommandIndex.parse(
    await client.fetchApplicationCommandIndex(channel.guildId),
  );
  return { channelId, guildId: channel.guildId, ...result };
}
