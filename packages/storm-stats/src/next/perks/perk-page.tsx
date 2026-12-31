import { useLocation } from "@tanstack/react-router";
import { NotBuiltYet } from "@shepherdjerred/storm-stats/next/ui/not-built.tsx";
import { TRACKS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/tracks-catalog.ts";
import { PerksLayout } from "./layout.tsx";
import { TrackPage } from "./track-page.tsx";

export function PerkPage() {
  const id = useLocation({
    select: (location) => location.pathname.split("/").at(2),
  });
  const track = TRACKS_CATALOG.tracks.find((entry) => entry.id === id);
  return (
    <PerksLayout>
      {track === undefined ? (
        <NotBuiltYet title="Levels and perks" />
      ) : (
        <TrackPage key={track.id} track={track} />
      )}
    </PerksLayout>
  );
}
