import { Flame, Skull, Swords, Trophy } from "lucide-react";
import type {
  PlayerCombatSummary,
  PlayerProfileResponse,
} from "@shepherdjerred/storm-stats/shared/player-contract.ts";
import { displayPlayerName } from "@shepherdjerred/storm-stats/shared/player-name.ts";
import {
  formatCount,
  formatDecimal,
  formatHours,
  formatInt,
  formatTitleIdentifier,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { playerProfilePathFor } from "@shepherdjerred/storm-stats/client/router.ts";
import {
  ActivityCalendarHeatmap,
  ShareBreakdownPanel,
} from "@shepherdjerred/storm-stats/client/components/charts-matrix.tsx";
import { CombatFeedTable } from "@shepherdjerred/storm-stats/client/components/combat-feed-table.tsx";
import { SessionsAccordion } from "@shepherdjerred/storm-stats/client/components/sessions-accordion.tsx";
import { SpaLink } from "@shepherdjerred/storm-stats/client/components/spa-link.tsx";
import { kpi, KpiGrid, PanelFrame } from "./player-profile-panels.tsx";
export function PlayerOverviewTab({
  data,
}: {
  readonly data: PlayerProfileResponse;
}) {
  const preview = data.recentSessions.slice(0, 5);
  return (
    <>
      <PanelFrame
        title="365-Day Personal Activity Calendar"
        subtitle="Daily active hours over the past year"
      >
        <ActivityCalendarHeatmap
          days={data.calendar365d}
          caption={`${displayPlayerName(data.player.name, data.player.uuid)} 365-day activity heatmap`}
          maxDays={365}
        />
      </PanelFrame>
      <div className="grid-2">
        <ShareBreakdownPanel
          title="World Playtime Breakdown"
          subtitle="Personal active hours by world"
          items={data.worldBreakdown.map((w) => ({
            key: w.world,
            label: w.label,
            sharePercent: w.sharePercent,
            detail: `${formatHours(w.activeHours)} active`,
          }))}
        />
        <ShareBreakdownPanel
          title="Game Mode Breakdown"
          subtitle="Personal active hours by mode"
          items={data.modeBreakdown.map((m) => ({
            key: m.mode,
            label: m.label,
            sharePercent: m.sharePercent,
            detail: `${formatHours(m.activeHours)} active`,
          }))}
        />
      </div>
      <PanelFrame
        title="Recent Sessions"
        subtitle={`Latest ${formatCount(preview.length, "session")} for ${displayPlayerName(data.player.name, data.player.uuid)}`}
      >
        <SessionsAccordion sessions={preview} showPlayerIdentity={false} />
        <SpaLink
          className="btn"
          href={playerProfilePathFor(
            data.player.name,
            data.player.uuid,
            "history",
          )}
        >
          All sessions and personal bests
        </SpaLink>
      </PanelFrame>
    </>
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
