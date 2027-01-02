import { useState, type ReactNode, type SyntheticEvent } from "react";
import { useRouter } from "@tanstack/react-router";
import { Panel } from "@shepherdjerred/storm-theme/react";

/** Opens a player's page by name. */
export function FindPlayer(): ReactNode {
  const router = useRouter();
  const [name, setName] = useState("");
  function submit(event: SyntheticEvent) {
    event.preventDefault();
    const player = name.trim();
    if (player !== "")
      void router.navigate({ href: `/player/${encodeURIComponent(player)}` });
  }
  return (
    <Panel title="Find a player" variant="minor">
      <form className="leaderboardsFind" role="search" onSubmit={submit}>
        <label>
          <span className="stormVisuallyHidden">Player name</span>
          <input
            type="search"
            value={name}
            maxLength={64}
            placeholder="Minecraft name"
            autoComplete="off"
            onChange={(event) => {
              setName(event.currentTarget.value);
            }}
          />
        </label>
        <button type="submit" className="statsButton">
          Go
        </button>
      </form>
    </Panel>
  );
}
