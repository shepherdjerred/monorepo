import { DiscordChannelIdSchema } from "@scout-for-lol/data";
import { useSearchParams } from "react-router";
import { AddPlayerPage } from "#src/components/manage-server/add-player-page.tsx";
import { useGuildParams } from "#src/lib/routes/route-params.ts";

/** `/g/:guildId/add-player`, optionally `?channel=` to start on one. */
export function GuildAddPlayer() {
  const { guildId } = useGuildParams();
  const [search] = useSearchParams();
  const channel = DiscordChannelIdSchema.safeParse(search.get("channel"));
  return (
    <AddPlayerPage
      guildId={guildId}
      initialChannelId={channel.success ? channel.data : undefined}
    />
  );
}
