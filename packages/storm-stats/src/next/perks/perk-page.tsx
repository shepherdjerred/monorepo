import { useLocation } from "@tanstack/react-router";
import { SKILLS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/skills-catalog.ts";
import { TRACKS_CATALOG } from "@shepherdjerred/storm-stats/shared/next/perks/tracks-catalog.ts";
import { PerksLayout } from "./layout.tsx";
import { SkillPage } from "./skill-page.tsx";
import { TrackPage } from "./track-page.tsx";

/** A track's or a skill's page; the address is one of the two. */
export function PerkPage() {
  const id = useLocation({
    select: (location) => location.pathname.split("/").at(2),
  });
  const track = TRACKS_CATALOG.tracks.find((entry) => entry.id === id);
  const skill = SKILLS_CATALOG.skills.find((entry) => entry.id === id);
  return (
    <PerksLayout>
      {track === undefined ? null : <TrackPage key={track.id} track={track} />}
      {skill === undefined ? null : <SkillPage key={skill.id} skill={skill} />}
    </PerksLayout>
  );
}
