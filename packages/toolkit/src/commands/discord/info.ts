import { daemonRequest } from "#lib/discord/client.ts";
import {
  ChannelsResponseSchema,
  GuildsResponseSchema,
} from "#lib/discord/ipc.ts";
import type { NamedIdentity } from "#lib/discord/identity.ts";
import { renderChannels, renderGuilds } from "#lib/discord/render.ts";

export async function guildsCommand(options: {
  json: boolean;
  identity?: NamedIdentity | undefined;
}): Promise<void> {
  const result = await daemonRequest(
    GuildsResponseSchema,
    "/guilds",
    undefined,
    options.identity,
  );
  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    return;
  }
  console.log(renderGuilds(result));
}

export async function channelsCommand(
  guildId: string,
  options: { json: boolean; identity?: NamedIdentity | undefined },
): Promise<void> {
  const result = await daemonRequest(
    ChannelsResponseSchema,
    `/channels?guildId=${encodeURIComponent(guildId)}`,
    undefined,
    options.identity,
  );
  if (options.json) {
    console.log(JSON.stringify(result.channels, null, 2));
    return;
  }
  console.log(renderChannels(result));
}
