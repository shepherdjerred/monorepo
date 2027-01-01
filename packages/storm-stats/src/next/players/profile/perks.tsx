import type { ReactNode } from "react";
import {
  PlayerPagePerksSchema,
  type PlayerPagePerks,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import {
  STORM_SKILLS,
  STORM_TRACKS,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { EmptyState } from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import {
  formatInt,
  formatTitleIdentifier,
  formatTrackLevel,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { ProfileRead, ProfileTable } from "./parts.tsx";

/** The game's own names in its order, then any it has added since. */
function inGameOrder(
  known: readonly string[],
  ...found: readonly Readonly<Record<string, number>>[]
): string[] {
  return [
    ...new Set([...known, ...found.flatMap((values) => Object.keys(values))]),
  ];
}

const trackLevel = (level: number) =>
  Math.round(level) <= 0 ? "Not started" : formatTrackLevel(level);

function Perks({ gameplay, progression }: PlayerPagePerks) {
  if (gameplay === null)
    return (
      <EmptyState>No skills or tracks recorded for this player.</EmptyState>
    );
  const xp = progression?.skillXp ?? {};
  return (
    <>
      <ProfileTable
        title="Tracks"
        columns={{ headers: ["Track", "Level"] }}
        empty="No tracks yet."
        rows={inGameOrder(STORM_TRACKS, gameplay.tracks).map((track) => ({
          key: track,
          cells: [
            <span key="name">
              {formatTitleIdentifier(track)}
              {progression?.primaryTrack === track ? (
                <span className="stormMuted"> · chosen first</span>
              ) : null}
            </span>,
            trackLevel(gameplay.tracks[track] ?? 0),
          ],
        }))}
      />
      <ProfileTable
        title="Skills"
        note={`Power ${formatInt(gameplay.powerLevel)}`}
        columns={{
          headers: ["Skill", "Level", "XP"],
          numbers: ["Level", "XP"],
        }}
        empty="No skills yet."
        rows={inGameOrder(STORM_SKILLS, gameplay.skills, xp).map((skill) => ({
          key: skill,
          cells: [
            formatTitleIdentifier(skill),
            formatInt(gameplay.skills[skill] ?? 0),
            formatInt(xp[skill] ?? 0),
          ],
        }))}
      />
    </>
  );
}

export function PerksSection({ uuid }: { readonly uuid: string }): ReactNode {
  return (
    <ProfileRead
      uuid={uuid}
      section="perks"
      schema={PlayerPagePerksSchema}
      label="Loading perks"
    >
      {(data) => <Perks {...data} />}
    </ProfileRead>
  );
}
