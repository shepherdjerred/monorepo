import { Flame, Skull, Swords, Trophy } from "lucide-react";
import type { CombatFeedRow } from "@shepherdjerred/storm-stats/shared/gameplay-contract.ts";
import type { PlayerCombatSummary } from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import {
  formatCombatKind,
  formatCount,
  formatDateTime,
  formatDecimal,
  formatInt,
  formatRelativeTime,
  formatTitleIdentifier,
  formatWorldLabel,
} from "@shepherdjerred/storm-stats/client/format.ts";
import { PlayerIdentityLink } from "./brand.tsx";
import { ShareBreakdownPanel } from "./charts-matrix.tsx";
import { ResponsiveTable } from "./sortable-table.tsx";
import {
  kpi,
  KpiGrid,
  PanelFrame,
} from "@shepherdjerred/storm-stats/client/views/player-profile-panels.tsx";

function combatKindBadgeClass(kind: CombatFeedRow["combatKind"]): string {
  switch (kind) {
    case "pvp":
      return "pill pill-danger";
    case "pve_kill":
      return "pill pill-regular";
    case "pve_death":
      return "pill pill-irregular";
    case "env_death":
      return "pill pill-inactive";
  }
}

function renderMobName(
  mobType: string,
  mobLevel: number | null,
  asPill: boolean,
) {
  return (
    <span className="mob-label-group">
      <span className={asPill ? "pill pill-irregular" : undefined}>
        {formatTitleIdentifier(mobType)}
      </span>
      {mobLevel === null ? null : (
        <span className="pill mob-level-badge">Lv {mobLevel}</span>
      )}
    </span>
  );
}

function renderAttacker(row: CombatFeedRow) {
  if (row.killerName !== null) {
    return (
      <PlayerIdentityLink
        uuid={row.killerUuid}
        name={row.killerName}
        skinHash={row.killerSkinHash}
      />
    );
  }
  if (row.mobType !== null) {
    return renderMobName(row.mobType, row.mobLevel, true);
  }
  return <span className="panel-subtitle">Environment</span>;
}

function renderVictim(row: CombatFeedRow) {
  if (row.victimName !== null) {
    return (
      <PlayerIdentityLink
        uuid={row.victimUuid}
        name={row.victimName}
        skinHash={row.victimSkinHash}
      />
    );
  }
  return row.mobType === null ? (
    <span className="panel-subtitle">—</span>
  ) : (
    renderMobName(row.mobType, row.mobLevel, false)
  );
}

export function CombatFeedTable({
  rows,
  caption,
}: {
  readonly rows: readonly CombatFeedRow[];
  readonly caption: string;
}) {
  if (rows.length === 0) {
    return <p className="panel-subtitle">No combat events recorded yet.</p>;
  }

  return (
    <ResponsiveTable caption={caption}>
      <thead>
        <tr>
          <th scope="col">Time</th>
          <th scope="col">Type</th>
          <th scope="col">Attacker / Cause</th>
          <th scope="col">Victim / Target</th>
          <th scope="col">Weapon</th>
          <th scope="col">World</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.eventId}>
            <th scope="row">
              <div>{formatRelativeTime(row.occurredAt)}</div>
              <div className="panel-subtitle">
                {formatDateTime(row.occurredAt)}
              </div>
            </th>
            <td data-label="Type">
              <span className={combatKindBadgeClass(row.combatKind)}>
                {formatCombatKind(row.combatKind)}
              </span>
            </td>
            <td data-label="Attacker / Cause">{renderAttacker(row)}</td>
            <td data-label="Victim / Target">{renderVictim(row)}</td>
            <td data-label="Weapon">
              <span className="mono">{formatTitleIdentifier(row.weapon)}</span>
            </td>
            <td data-label="World">{formatWorldLabel(row.world)}</td>
          </tr>
        ))}
      </tbody>
    </ResponsiveTable>
  );
}

export function PlayerCombatPanel({
  combat,
  highestMobLevelSlain,
}: {
  readonly combat: PlayerCombatSummary;
  readonly highestMobLevelSlain: number;
}) {
  return (
    <div className="stack-lg">
      <KpiGrid
        ariaLabel="Player combat summary"
        items={[
          kpi(
            "Survival PvP K/D",
            Swords,
            formatDecimal(combat.kdr, 2),
            `${formatInt(combat.pvpKills)} kills / ${formatInt(combat.pvpDeaths)} deaths`,
          ),
          kpi(
            "Mobs Defeated",
            Trophy,
            formatInt(combat.mobKills),
            `Killed by mobs: ${formatInt(combat.mobDeaths)}`,
          ),
          kpi(
            "Highest Mob Slain",
            Flame,
            highestMobLevelSlain > 0
              ? `Lv ${formatInt(highestMobLevelSlain)}`
              : "—",
            "Levelled mobs (Lv 1–50)",
          ),
          kpi(
            "Environmental Deaths",
            Skull,
            formatInt(combat.envDeaths),
            "Fall, lava, void & hazard deaths",
          ),
        ]}
      />
      <ShareBreakdownPanel
        title="Favorite Weapons"
        subtitle="Share of player combat kills"
        items={combat.favoriteWeapons.map((w) => ({
          key: w.weapon,
          label: formatTitleIdentifier(w.weapon),
          sharePercent: w.sharePercent,
          detail: formatCount(w.kills, "kill"),
        }))}
      />
      <PanelFrame
        title="Recent Combat Log"
        subtitle={`Latest ${formatInt(combat.recentCombat.length)} combat encounters`}
      >
        <CombatFeedTable
          rows={combat.recentCombat}
          caption="Player recent combat log"
        />
      </PanelFrame>
    </div>
  );
}
