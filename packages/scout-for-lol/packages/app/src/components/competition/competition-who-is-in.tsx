import { PlayerIdSchema, type DiscordGuildId } from "@scout-for-lol/data";
import { MultiSelect } from "@scout-for-lol/design-system/components/forms/multi-select";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { useEveryPlayer } from "#src/components/manage-server/use-every-player.ts";

/** The server's roster cap, and the most people a competition can start with. */
const MAX_PICKS = 100;

/**
 * Who starts in the competition: nobody picked means everyone Scout tracks.
 * Every page of players is loaded, so the list is never cut short.
 */
export function CompetitionWhoIsIn(props: {
  guildId: DiscordGuildId;
  value: number[];
  onChange: (next: number[]) => void;
  error?: string | undefined;
}) {
  const players = useEveryPlayer(props.guildId);

  const full = props.value.length >= MAX_PICKS;
  const options = (players.data ?? []).map((player) => ({
    value: player.id.toString(),
    label: player.alias,
    disabled: full && !props.value.includes(PlayerIdSchema.parse(player.id)),
  }));

  return (
    <div className="grid content-start gap-2">
      <MultiSelect
        className="scout-multi-select--field"
        label="Who’s in"
        placeholder="Everyone"
        searchPlaceholder="Search players"
        emptyText="No players found"
        groups={[{ options }]}
        value={props.value.map(String)}
        isLoading={players.isLoading}
        onValueChange={(next) => {
          props.onChange(next.map((id) => PlayerIdSchema.parse(Number(id))));
        }}
        {...(props.error === undefined ? {} : { error: props.error })}
      />
      {players.isError ? (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className="m-0 text-scout-danger">Couldn’t load players.</p>
          <Chip variant="ghost" onClick={() => void players.refetch()}>
            Retry
          </Chip>
        </div>
      ) : null}
    </div>
  );
}
