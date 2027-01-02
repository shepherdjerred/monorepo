import { PlayerListPage } from "#src/components/player/list/player-list-page.tsx";
import { useRouteGuildId } from "#src/lib/routes/route-params.ts";

export function PlayerList() {
  const guildId = useRouteGuildId();
  if (guildId === undefined) {
    return <p className="text-sm text-scout-danger">Missing guild id</p>;
  }
  return <PlayerListPage guildId={guildId} />;
}
