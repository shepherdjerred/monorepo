import type { ReactNode } from "react";
import { BarList, Panel } from "@shepherdjerred/storm-theme/react";
import {
  PlayerPageFightingSchema,
  type PlayerPageFighting,
} from "@shepherdjerred/storm-stats/shared/next/players-profile.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import {
  formatDecimal,
  formatInt,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { formatShortDay } from "@shepherdjerred/storm-stats/next/players/format.ts";
import { FactsPanel, ProfileRead, ProfileTable } from "./parts.tsx";
import { Rivals } from "./rivals.tsx";

type Fight = PlayerPageFighting["combat"]["recentCombat"][number];

function opponent(
  uuid: string | null,
  name: string | null,
  mob: string | null,
) {
  if (uuid !== null) return displayPlayerName(name, uuid);
  return mob === null ? "The world" : formatTitleIdentifier(mob);
}

function fight(row: Fight, nowIso: string) {
  const killer = opponent(row.killerUuid, row.killerName, row.mobType);
  const victim = opponent(row.victimUuid, row.victimName, row.mobType);
  return {
    key: row.eventId,
    cells: [
      `${killer} killed ${victim}`,
      formatShortDay(row.occurredAt, nowIso).replaceAll(" ", "\u{A0}"),
    ],
  };
}

function Fighting({
  uuid,
  combat,
  nowIso,
}: PlayerPageFighting & {
  readonly uuid: string;
  readonly nowIso: string;
}) {
  return (
    <>
      <FactsPanel
        title="Combat"
        items={[
          ["Player kills", formatInt(combat.pvpKills)],
          ["Killed by players", formatInt(combat.pvpDeaths)],
          ["Kills per death", formatDecimal(combat.kdr, 2)],
          ["Mobs slain", formatInt(combat.mobKills)],
          ["Killed by mobs", formatInt(combat.mobDeaths)],
          ["Other deaths", formatInt(combat.envDeaths)],
          ["Toughest mob level", formatInt(combat.highestMobLevelSlain)],
        ]}
      />
      <Rivals uuid={uuid} />
      {combat.favoriteWeapons.length === 0 ? null : (
        <Panel variant="minor" title="Favourite weapons">
          <BarList
            rows={combat.favoriteWeapons.map((weapon) => ({
              key: weapon.weapon,
              label: formatTitleIdentifier(weapon.weapon),
              value: weapon.kills,
            }))}
          />
        </Panel>
      )}
      <ProfileTable
        title="Recent fights"
        columns={{ headers: ["What happened", "When"] }}
        empty="No fights recorded yet."
        rows={combat.recentCombat.map((row) => fight(row, nowIso))}
      />
    </>
  );
}

export function FightingSection({
  uuid,
  nowIso,
}: {
  readonly uuid: string;
  readonly nowIso: string;
}): ReactNode {
  return (
    <ProfileRead
      uuid={uuid}
      section="fighting"
      schema={PlayerPageFightingSchema}
      label="Loading fights"
    >
      {(data) => <Fighting {...data} uuid={uuid} nowIso={nowIso} />}
    </ProfileRead>
  );
}
