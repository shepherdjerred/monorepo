import { useState, type ReactNode, type SyntheticEvent } from "react";
import type { MinigamesQuery } from "@shepherdjerred/storm-stats/shared/minigames.ts";
import { gamesHref, useShow, type GamesSectionId } from "./address.ts";

/** Narrows a section's player table to a name, from its first page. */
export function FindPlayer({
  section,
  query,
}: {
  readonly section: GamesSectionId;
  /** The table's own parameters, its board among them. */
  readonly query: MinigamesQuery;
}): ReactNode {
  const show = useShow();
  const [name, setName] = useState(query.player ?? "");
  function submit(event: SyntheticEvent) {
    event.preventDefault();
    const player = name.trim();
    show(
      gamesHref(section, {
        ...query,
        player: player === "" ? undefined : player,
        page: undefined,
      }),
    );
  }
  return (
    <form className="gamesFind" role="search" onSubmit={submit}>
      <label>
        <span className="stormVisuallyHidden">Player name</span>
        <input
          type="search"
          value={name}
          maxLength={64}
          placeholder="Player name"
          autoComplete="off"
          onChange={(event) => {
            setName(event.currentTarget.value);
          }}
        />
      </label>
      <button type="submit" className="statsButton">
        Find
      </button>
    </form>
  );
}
