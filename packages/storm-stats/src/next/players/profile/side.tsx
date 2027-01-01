import type { ReactNode, SubmitEvent } from "react";
import { useNavigate } from "@tanstack/react-router";
import { Panel } from "@shepherdjerred/storm-theme/react";
import type { PlayerPageHeader } from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import { formatCount } from "@shepherdjerred/storm-stats/shared/format/format.ts";

export function FindPlayer(): ReactNode {
  const navigate = useNavigate();
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get("q");
    if (typeof value === "string")
      void navigate({
        href: `/players?q=${encodeURIComponent(value.trim())}`,
      });
  }
  return (
    <Panel variant="minor" title="Find a player">
      <form className="profileForm" role="search" onSubmit={submit}>
        <label className="playersField">
          Name
          <input
            type="search"
            name="q"
            maxLength={64}
            spellCheck={false}
            autoCapitalize="none"
          />
        </label>
        <button type="submit" className="statsButton">
          Go
        </button>
      </form>
    </Panel>
  );
}

export function TownCard({
  home,
}: {
  readonly home: PlayerPageHeader["home"];
}): ReactNode {
  if (typeof home?.name !== "string") return null;
  return (
    <Panel variant="minor" title={home.name}>
      <p>
        A {home.kind} with {formatCount(home.claims, "claim")}.
      </p>
      <SiteLink href={`/towns/${encodeURIComponent(home.name)}`}>
        {home.kind === "camp" ? "Camp page" : "Town page"}
      </SiteLink>
    </Panel>
  );
}
